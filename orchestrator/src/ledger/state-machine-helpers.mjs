import os from 'node:os';
import path from 'node:path';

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
  if (run?.state === 'STARTING' && !run?.os_pid) {
    return { noEffectProven: true, reason: 'CRASH_BEFORE_PROCESS_SPAWN' };
  }
  return { noEffectProven: false, reason: 'SPAWNED_RUN_REQUIRES_EFFECT_AUDIT' };
}
