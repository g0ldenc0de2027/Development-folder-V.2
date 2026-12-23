/**
 * Persistent Studio Portfolio Fingerprint Registry for DF Design Engine v3.0.
 * Zero external dependencies, Node >= 22 ESM.
 *
 * Wave A (T-450) hardening for Audit A3 P01 & P02:
 *   - Distinguishes ENOENT (empty) from corrupt JSON, unsupported schemaVersion, and oversized files.
 *   - Never overwrites an unreadable or oversized existing registry.
 *   - Validates serialized UTF-8 byte length <= MAX_PORTFOLIO_BYTES and JSON round-trip before rename.
 *   - Serializes read-modify-write across OS processes via an exclusive lockfile with stale-PID recovery.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MAX_PORTFOLIO_BYTES = 1_048_576;
const WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));

export function resolveDefaultPortfolioRegistryPath() {
  return path.resolve(HERE, '..', '..', 'data', 'design-portfolio-fingerprints.json');
}

function sleepSyncMs(ms) {
  Atomics.wait(WAIT_BUF, 0, 0, Math.max(1, ms));
}

function lstatIfExists(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== 'ESRCH';
  }
}

function tryCleanupStaleLock(lockPath, staleMs) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const info = JSON.parse(raw);
    const ageMs = Date.now() - Number(info?.createdAtMs || 0);
    const pid = Number(info?.pid || 0);
    if (Number.isSafeInteger(pid) && pid > 0 ? !isPidAlive(pid) : ageMs > staleMs) {
      fs.unlinkSync(lockPath);
      return true;
    }
  } catch (err) {
    if (err?.code === 'ENOENT') return true;
    if (!(err instanceof SyntaxError)) return false;
    try {
      const st = fs.lstatSync(lockPath);
      if (Date.now() - st.mtimeMs > staleMs) {
        fs.unlinkSync(lockPath);
        return true;
      }
    } catch { /* ignore */ }
  }
  return false;
}

function withExclusiveFileLock(lockPath, fn, { timeoutMs = 8000, staleMs = 30000 } = {}) {
  const deadline = performance.now() + Math.max(500, timeoutMs);
  let acquired = false;
  let attempt = 0;

  while (!acquired) {
    let fd = null;
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, createdAtMs: Date.now() }) + '\n', null, 'utf8');
      fs.closeSync(fd);
      fd = null;
      acquired = true;
    } catch (err) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* preserve initialization error */ }
        try { fs.unlinkSync(lockPath); } catch { /* preserve initialization error */ }
        throw err;
      }
      const exists = err?.code === 'EEXIST';
      const sharing = process.platform === 'win32' && err?.code === 'EPERM';
      if (exists || sharing) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          if (sharing) throw err;
          throw new Error(`PORTFOLIO_LOCK_TIMEOUT:${path.basename(lockPath)}`);
        }
        if (exists && tryCleanupStaleLock(lockPath, staleMs)) continue;
        attempt++;
        sleepSyncMs(Math.min(remaining, 60, 10 + (attempt % 5) * 10));
        continue;
      }
      throw err;
    }
  }

  try {
    return fn();
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

function normalizeEntry(dna) {
  if (!dna || typeof dna !== 'object' || Array.isArray(dna)) return null;
  const projectId = String(dna.project_id || '').trim();
  const archetype = String(dna.archetype || '').trim();
  if (!projectId || !archetype) return null;
  return {
    project_id: projectId,
    archetype,
    axes: {
      grid: { system: String(dna.axes?.grid?.system || '') },
      density: String(dna.axes?.density || ''),
      typography: { display_family: String(dna.axes?.typography?.display_family || '') },
      color: { accent_hue: Number(dna.axes?.color?.accent_hue ?? 0) },
      surfaces: { elevation_model: String(dna.axes?.surfaces?.elevation_model || '') },
    },
    portfolio_fingerprint: {
      vector_hash: String(dna.portfolio_fingerprint?.vector_hash || ''),
      max_similarity: Number(dna.portfolio_fingerprint?.max_similarity ?? 0),
    },
  };
}

export function readPortfolioRegistryStrict(registryPath = '') {
  const target = path.resolve(String(registryPath || '').trim() || resolveDefaultPortfolioRegistryPath());
  const dirStat = lstatIfExists(path.dirname(target));
  if (!dirStat) return { exists: false, schemaVersion: 1, entries: [], bytes: 0 };
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error('PORTFOLIO_UNSAFE_DIR');
  }
  const fileStat = lstatIfExists(target);
  if (!fileStat) return { exists: false, schemaVersion: 1, entries: [], bytes: 0 };
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new Error('PORTFOLIO_UNSAFE_TARGET');
  }
  if (fileStat.size > MAX_PORTFOLIO_BYTES) {
    throw new Error(`PORTFOLIO_SIZE_LIMIT_EXCEEDED:${fileStat.size}>${MAX_PORTFOLIO_BYTES}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`PORTFOLIO_CORRUPT_REGISTRY:${err?.message || 'invalid JSON'}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('PORTFOLIO_CORRUPT_REGISTRY:not an object or array');
  }
  if (!Array.isArray(parsed) && parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
    throw new Error(`PORTFOLIO_UNSUPPORTED_SCHEMA:${parsed.schemaVersion}`);
  }
  const list = Array.isArray(parsed) ? parsed : parsed.entries;
  if (!Array.isArray(list)) {
    throw new Error('PORTFOLIO_CORRUPT_REGISTRY:missing entries array');
  }
  return {
    exists: true,
    schemaVersion: 1,
    entries: list.map(normalizeEntry).filter(Boolean),
    bytes: fileStat.size,
  };
}

export function loadPortfolioFingerprints(registryPath = '', { strict = false } = {}) {
  try {
    return readPortfolioRegistryStrict(registryPath).entries;
  } catch (err) {
    if (strict || String(err?.message || '').startsWith('PORTFOLIO_UNSAFE_')) throw err;
    return [];
  }
}

function renameWithRetry(src, dst) {
  for (let i = 0; i < 8; i++) {
    try {
      fs.renameSync(src, dst);
      return;
    } catch (err) {
      if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && i < 7) {
        sleepSyncMs(15 + i * 10);
        continue;
      }
      throw err;
    }
  }
}

export function registerPortfolioFingerprint(dna, registryPath = '') {
  const entry = normalizeEntry(dna);
  if (!entry) throw new Error('PORTFOLIO_INVALID_DNA_ENTRY');
  const target = path.resolve(String(registryPath || '').trim() || resolveDefaultPortfolioRegistryPath());
  const dir = path.dirname(target);

  const preDir = lstatIfExists(dir);
  if (preDir && (preDir.isSymbolicLink() || !preDir.isDirectory())) {
    throw new Error('PORTFOLIO_UNSAFE_DIR');
  }
  const preFile = lstatIfExists(target);
  if (preFile && (preFile.isSymbolicLink() || !preFile.isFile())) {
    throw new Error('PORTFOLIO_UNSAFE_TARGET');
  }

  fs.mkdirSync(dir, { recursive: true });
  const postDir = fs.lstatSync(dir);
  if (postDir.isSymbolicLink() || !postDir.isDirectory()) {
    throw new Error('PORTFOLIO_UNSAFE_DIR');
  }

  const lockPath = `${target}.lock`;
  return withExclusiveFileLock(lockPath, () => {
    const postFile = lstatIfExists(target);
    if (postFile && (postFile.isSymbolicLink() || !postFile.isFile())) {
      throw new Error('PORTFOLIO_UNSAFE_TARGET');
    }

    const current = readPortfolioRegistryStrict(target);
    const existing = current.entries.filter((e) => e.project_id !== entry.project_id);
    const next = [...existing, entry].sort((a, b) => a.project_id.localeCompare(b.project_id));
    const payload = JSON.stringify({ schemaVersion: 1, entries: next }, null, 2) + '\n';
    const byteLen = Buffer.byteLength(payload, 'utf8');
    if (byteLen > MAX_PORTFOLIO_BYTES) {
      throw new Error(`PORTFOLIO_SIZE_LIMIT_EXCEEDED:${byteLen}>${MAX_PORTFOLIO_BYTES}`);
    }
    const roundTrip = JSON.parse(payload);
    if (!Array.isArray(roundTrip.entries) || roundTrip.entries.length !== next.length) {
      throw new Error('PORTFOLIO_SERIALIZATION_CHECK_FAILED');
    }

    const tmp = path.join(dir, `.portfolio-fp.${process.pid}.${crypto.randomUUID()}.tmp`);
    let fd = null;
    try {
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeSync(fd, payload, null, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      renameWithRetry(tmp, target);
      return {
        ok: true,
        count: next.length,
        bytes: byteLen,
        projectId: entry.project_id,
        vectorHash: entry.portfolio_fingerprint.vector_hash,
      };
    } catch (err) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw err;
    }
  });
}
