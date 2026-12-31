import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLlmCircuitBreaker } from './llm-circuit-breaker.mjs';
import { hardenNtfsDaclSync } from './win-safe-io.mjs';

export function resolveCircuitBreakerStatePath() {
  const override = String(process.env.DF_CIRCUIT_BREAKER_STATE_PATH || '').trim();
  if (override) return path.resolve(override);
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'df-control-center', 'llm-circuit-breaker.json');
  }
  return path.join(os.homedir(), '.local', 'share', 'df-control-center', 'llm-circuit-breaker.json');
}

function writeJsonAtomicSync(filePath, payload) {
  const abs = path.resolve(filePath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${abs}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  if (process.platform === 'win32') {
    const aclRes = hardenNtfsDaclSync(tmp, { isDir: false, strict: true, fresh: true });
    if (!aclRes?.ok) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw new Error(`NTFS_ACL_HARDEN_FAILED:${aclRes?.error || 'UNKNOWN'}`);
    }
  }
  const sleepArr = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(tmp, abs);
      return;
    } catch (err) {
      const code = String(err?.code || '');
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code) || attempt === 4) {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        throw err;
      }
      Atomics.wait(sleepArr, 0, 0, 20 * (attempt + 1));
    }
  }
}

/**
 * Wraps the pure L1a LLM circuit breaker with atomic disk persistence and NTFS DACL hardening
 * so provider cooldowns survive process restarts while expired entries are pruned on load.
 */
export function createPersistentLlmCircuitBreaker({
  statePath = '',
  cooldownLadderMs = undefined,
  nowFn = Date.now,
} = {}) {
  const resolvedPath = statePath ? path.resolve(statePath) : resolveCircuitBreakerStatePath();
  const breaker = createLlmCircuitBreaker({ cooldownLadderMs });
  let lastPersistError = '';

  try {
    if (fs.existsSync(resolvedPath)) {
      const raw = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
      breaker.hydrateState(raw, nowFn());
    }
  } catch {
    // Ignore corrupt persisted state; start clean
  }

  function flush(ts = nowFn()) {
    try {
      writeJsonAtomicSync(resolvedPath, breaker.exportState(ts));
      lastPersistError = '';
      return true;
    } catch (err) {
      lastPersistError = String(err?.message || err).slice(0, 160);
      return false;
    }
  }

  return {
    statePath: resolvedPath,
    getGeneration: (providerId) => breaker.getGeneration(providerId),
    canExecute: (providerId, nowMs = nowFn()) => breaker.canExecute(providerId, nowMs),
    recordFailure: (providerId, failureInfo = {}, nowMs = nowFn()) => {
      const res = breaker.recordFailure(providerId, failureInfo, nowMs);
      if (res.tripped) flush(nowMs);
      return res;
    },
    recordSuccess: (providerId, expectedGeneration = null) => {
      const applied = breaker.recordSuccess(providerId, expectedGeneration);
      if (applied) flush(nowFn());
      return applied;
    },
    getSnapshot: (nowMs = nowFn()) => breaker.getSnapshot(nowMs),
    reset: (providerId = '') => {
      breaker.reset(providerId);
      flush(nowFn());
    },
    exportState: (nowMs = nowFn()) => breaker.exportState(nowMs),
    hydrateState: (saved, nowMs = nowFn()) => breaker.hydrateState(saved, nowMs),
    flush,
    getLastPersistError: () => lastPersistError,
  };
}

let cachedSingleton = null;
let cachedSingletonPath = '';

export function getPersistentLlmCircuitBreaker({ statePath = '' } = {}) {
  const hasExplicitPath = Boolean(statePath || String(process.env.DF_CIRCUIT_BREAKER_STATE_PATH || '').trim());
  const inNodeTest = Boolean(process.env.NODE_TEST_CONTEXT);
  if (inNodeTest && !hasExplicitPath) {
    // Isolate default singleton during node --test runs so unit test failures never pollute user %LOCALAPPDATA%.
    if (!cachedSingleton || cachedSingletonPath !== '__node_test_memory__') {
      cachedSingleton = createPersistentLlmCircuitBreaker({
        statePath: path.join(os.tmpdir(), `df-cb-test-${process.pid}.json`),
      });
      cachedSingletonPath = '__node_test_memory__';
    }
    return cachedSingleton;
  }
  const target = statePath ? path.resolve(statePath) : resolveCircuitBreakerStatePath();
  if (!cachedSingleton || cachedSingletonPath !== target) {
    cachedSingleton = createPersistentLlmCircuitBreaker({ statePath: target });
    cachedSingletonPath = target;
  }
  return cachedSingleton;
}
