import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { recordRunTelemetry } from './telemetry-store.mjs';
import { ArbiterError } from './db.mjs';

export function hasFailureTelemetry(db, runId) {
  return Boolean(db.prepare(`
    SELECT 1 FROM events WHERE run_id = ?
      AND event_type IN ('RUN_INTERRUPTED', 'RUN_TIMEOUT_INDETERMINATE', 'RUN_CRASH_DETECTED')
    LIMIT 1
  `).get(runId));
}

export function recordFailureTelemetry(db, run, timeoutOrCrash, nowUtc) {
  if (hasFailureTelemetry(db, run.run_id)) return;
  recordRunTelemetry(db, {
    providerId: run.provider_id,
    modelId: run.model_id,
    channel: run.channel,
    effortLevel: run.effort_level || 'default',
    succeeded: false,
    timeoutOrCrash,
    nowUtc
  });
}

// Extracted from state-machine.mjs (Wave 8 / T-431): pure path/write-set/boot/process helpers.
/**
 * Computes a deterministic host boot identifier aligned with CLI reconcile buckets (60s granularity).
 * @returns {string}
 */
export function computeCurrentBootId() {
  const bootEpochBucket = Math.floor((Date.now() - os.uptime() * 1000) / 60_000) * 60_000;
  return `${os.hostname()}:${bootEpochBucket}`;
}

/**
 * Normalizes a repository-relative path for deterministic write_set collision checks.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRelPath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let norm = rawPath.trim().replaceAll('\\', '/').replace(/\/+/g, '/');
  if (!norm) return '';
  norm = path.posix.normalize(norm).replace(/^\/+/, '');
  if (norm.startsWith('./')) {
    norm = norm.slice(2);
  }
  if (norm.length > 1 && norm.endsWith('/')) {
    norm = norm.slice(0, -1);
  }
  return norm.toLowerCase();
}

export function globBasePrefix(normPath) {
  const wildcardMatch = /[*?\[]/.exec(normPath);
  if (!wildcardMatch) {
    return { rawPrefix: normPath, base: normPath, hasWildcard: false, endsAtDirBoundary: true };
  }
  const rawPrefix = normPath.slice(0, wildcardMatch.index);
  const endsAtDirBoundary = rawPrefix.length === 0 || rawPrefix.endsWith('/');
  let base = rawPrefix;
  while (base.endsWith('/') && base.length > 1) {
    base = base.slice(0, -1);
  }
  if (base === '/') base = '';
  return { rawPrefix, base, hasWildcard: true, endsAtDirBoundary };
}

export function pathsOverlap(normA, normB) {
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const ga = globBasePrefix(normA);
  const gb = globBasePrefix(normB);
  if (normA === '.' || normB === '.' || normA === '*' || normB === '*' || ga.base === '' || gb.base === '' || ga.base === '.' || gb.base === '.') {
    return true;
  }
  if (ga.base === gb.base) return true;
  if (gb.base.startsWith(`${ga.base}/`) || ga.base.startsWith(`${gb.base}/`)) return true;
  if (ga.hasWildcard && !ga.endsAtDirBoundary && gb.base.startsWith(ga.base)) return true;
  if (gb.hasWildcard && !gb.endsAtDirBoundary && ga.base.startsWith(gb.base)) return true;
  return false;
}

/**
 * Detects overlapping file/directory scopes between two write_sets.
 * @param {string[]} setA
 * @param {string[]} setB
 * @returns {string[]}
 */
export function writeSetsOverlap(setA, setB) {
  const normA = (Array.isArray(setA) ? setA : []).map(normalizeRelPath).filter(Boolean);
  const normB = (Array.isArray(setB) ? setB : []).map(normalizeRelPath).filter(Boolean);
  const overlaps = new Set();
  for (const a of normA) {
    for (const b of normB) {
      if (pathsOverlap(a, b)) {
        overlaps.add(a.length >= b.length ? a : b);
      }
    }
  }
  return [...overlaps];
}

export function parseJsonArray(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function parseJsonArrayStrict(raw, fieldName = 'json_array', { required = false } = {}) {
  if (raw === null || raw === undefined) {
    if (required) {
      throw new ArbiterError('ERR_CORRUPT_LEDGER_JSON', 500, `Missing required JSON array for "${fieldName}".`);
    }
    return [];
  }
  if (typeof raw !== 'string') {
    throw new ArbiterError('ERR_CORRUPT_LEDGER_JSON', 500, `Expected JSON string for "${fieldName}".`);
  }
  if (raw.trim().length === 0) {
    if (required) {
      throw new ArbiterError('ERR_CORRUPT_LEDGER_JSON', 500, `Empty required JSON array for "${fieldName}".`);
    }
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ArbiterError('ERR_CORRUPT_LEDGER_JSON', 500, `Corrupt JSON in "${fieldName}".`);
  }
  if (!Array.isArray(parsed)) {
    throw new ArbiterError('ERR_CORRUPT_LEDGER_JSON', 500, `Expected JSON array in "${fieldName}".`);
  }
  return parsed;
}

export function addSecondsIso(isoUtc, seconds) {
  const ms = Date.parse(isoUtc);
  const base = Number.isFinite(ms) ? ms : Date.now();
  return new Date(base + seconds * 1000).toISOString();
}

export function defaultIsProcessAlive(run) {
  if (!run?.os_pid || !Number.isInteger(run.os_pid) || run.os_pid <= 0) {
    return false;
  }
  try {
    process.kill(run.os_pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function defaultCheckWorktreeEffect(_task, run) {
  // Absence of os_pid while STARTING does not prove the child was never spawned before crash (CDX-001).
  if (run?.state === 'STARTING' && !run?.os_pid) {
    return { noEffectProven: false, reason: 'STARTING_WITHOUT_PID_REQUIRES_EFFECT_AUDIT' };
  }
  return { noEffectProven: false, reason: 'SPAWNED_RUN_REQUIRES_EFFECT_AUDIT' };
}

/**
 * Finds unresolved INDETERMINATE external effects in dispatch_outbox for a task,
 * independent of task revision lifecycle (Audit A3 O01).
 */
export function findUnresolvedEffectsForTask(db, taskId) {
  return db.prepare(`
    SELECT outbox_id, operation_key, task_id, assignment_id, run_id, reservation_id, effect_axis, status
    FROM dispatch_outbox
    WHERE task_id = ?
      AND effect_axis = 'INDETERMINATE'
      AND status NOT IN ('RESOLVED_NO_EFFECT', 'RESOLVED_APPLIED_NEEDS_OWNER', 'RESOLVED_OWNER_WAIVED', 'RESUMED_SUPERSEDED')
    ORDER BY created_at_utc ASC
  `).all(taskId);
}

/**
 * Computes approximate OS LastBootUpTimeUtc from monotonic uptime.
 * @returns {string}
 */
export function computeLastBootUpTimeUtc() {
  return new Date(Date.now() - Math.round(os.uptime() * 1000)).toISOString();
}

/**
 * Queries OS process creation time (UTC ISO string) for PID reuse verification.
 * Returns null if the process does not exist or its creation time cannot be read.
 * @param {number} pid
 * @returns {string | null}
 */
export function getProcessStartTimeUtc(pid) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 0) {
    return null;
  }
  if (numPid === process.pid) {
    return new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
  }
  try {
    if (process.platform === 'win32') {
      const cmd = `$ErrorActionPreference = 'Stop'; $p = Get-Process -Id ${numPid}; if ($p) { $p.StartTime.ToUniversalTime().ToString('o') }`;
      let out = '';
      try {
        out = execFileSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], {
          encoding: 'utf8',
          timeout: 3000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore']
        });
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          out = execFileSync('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], {
            encoding: 'utf8',
            timeout: 3000,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore']
          });
        } else {
          return null;
        }
      }
      const trimmed = String(out || '').trim();
      if (!trimmed) return null;
      const ms = Date.parse(trimmed);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    }
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(numPid)], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const trimmed = String(out || '').trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  } catch {
    return null;
  }
}

/**
 * Structured tri-state PID start-time verification (A3-R-001 / T-522):
 * distinguishes MATCH, MISMATCH (confirmed PID reuse), UNAVAILABLE (probe failure), and INVALID_METADATA.
 */
export function verifyPidStartTimeStatus(run, getStartTimeFn = getProcessStartTimeUtc) {
  if (!run?.os_pid || !run?.os_pid_start_utc) {
    return { status: 'INVALID_METADATA' };
  }
  const recordedMs = Date.parse(run.os_pid_start_utc);
  if (!Number.isFinite(recordedMs)) {
    return { status: 'INVALID_METADATA' };
  }
  const actualIso = getStartTimeFn(run.os_pid);
  if (!actualIso) {
    return { status: 'UNAVAILABLE' };
  }
  const actualMs = Date.parse(actualIso);
  if (!Number.isFinite(actualMs)) {
    return { status: 'UNAVAILABLE' };
  }
  if (actualMs > recordedMs + 2_000) {
    return { status: 'MISMATCH', actualIso };
  }
  if (recordedMs - actualMs > 120_000) {
    return { status: 'MISMATCH', actualIso };
  }
  return { status: 'MATCH', actualIso };
}

/**
 * Verifies that a live OS PID still belongs to the recorded run start timestamp (fail-closed on mismatch/unverifiable).
 */
export function defaultVerifyPidStartTime(run, getStartTimeFn = getProcessStartTimeUtc) {
  return verifyPidStartTimeStatus(run, getStartTimeFn).status === 'MATCH';
}

export function queryEventsPage(db, {
  limit = 50,
  taskId = null,
  runId = null,
  eventType = null,
  correlationId = null,
  beforeSeq = null,
  afterSeq = null,
} = {}) {
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 50));
  const where = [];
  const params = [];
  if (taskId) { where.push('task_id = ?'); params.push(String(taskId)); }
  if (runId) { where.push('run_id = ?'); params.push(String(runId)); }
  if (eventType) { where.push('event_type = ?'); params.push(String(eventType)); }
  if (correlationId) { where.push('correlation_id = ?'); params.push(String(correlationId)); }
  if (beforeSeq !== null && beforeSeq !== undefined && beforeSeq !== '') {
    const n = Number(beforeSeq);
    if (Number.isSafeInteger(n) && n >= 0) { where.push('seq < ?'); params.push(n); }
  }
  if (afterSeq !== null && afterSeq !== undefined && afterSeq !== '') {
    const n = Number(afterSeq);
    if (Number.isSafeInteger(n) && n >= 0) { where.push('seq > ?'); params.push(n); }
  }
  const sql = `SELECT * FROM events${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...params, safeLimit + 1);
  const hasMore = rows.length > safeLimit;
  const items = hasMore ? rows.slice(0, safeLimit) : rows;
  const nextBeforeSeq = hasMore && items.length > 0 ? items[items.length - 1].seq : null;
  return { items, nextBeforeSeq, hasMore };
}
