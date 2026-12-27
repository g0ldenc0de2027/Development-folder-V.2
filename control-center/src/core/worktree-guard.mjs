import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Shared Git worktree guard (adopted from MIT spannercg `src/sync/worktree.ts`).
 * Prevents silent cross-worktree index/spec/KB staleness by comparing
 * `--show-toplevel` vs `--git-common-dir` using an isolated GIT_* environment.
 */
export function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) delete env[key];
  }
  env.GCM_INTERACTIVE = 'never';
  env.LC_ALL = 'C';
  return env;
}

function sha256FileSafe(filePath) {
  try {
    const data = fsSync.readFileSync(filePath);
    return crypto.createHash('sha256').update(data).digest('hex');
  } catch {
    return '';
  }
}

function detectGitDirKind(toplevel) {
  const dotGit = path.join(toplevel, '.git');
  try {
    const st = fsSync.lstatSync(dotGit);
    if (st.isDirectory()) return { isSubmodule: false, isWorktreePointer: false };
    if (st.isFile()) {
      const raw = fsSync.readFileSync(dotGit, 'utf8');
      const m = /^gitdir:\s*(.+)$/mi.exec(raw);
      const gitDir = m ? m[1].trim().replace(/\\/g, '/').toLowerCase() : '';
      if (gitDir.includes('/modules/')) return { isSubmodule: true, isWorktreePointer: false };
      if (gitDir.includes('/worktrees/')) return { isSubmodule: false, isWorktreePointer: true };
    }
  } catch {
    // ignore missing or unreadable .git marker
  }
  return { isSubmodule: false, isWorktreePointer: false };
}

export function inspectGitWorktreeState(projectDir, { checkRelPaths = ['spec/SPEC.md'] } = {}) {
  const base = {
    checked: false,
    inGitRepo: false,
    isLinkedWorktree: false,
    isSubmodule: false,
    toplevel: '',
    commonDir: '',
    branch: '',
    headSha: '',
    mismatch: false,
    diverged: false,
    missingPaths: [],
    divergedPaths: [],
    warning: '',
  };
  if (!projectDir || !fsSync.existsSync(projectDir)) return base;

  const runGit = (args) => execFileSync('git', ['-C', projectDir, ...args], {
    env: cleanGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 5000,
  }).trim();

  try {
    const toplevel = runGit(['rev-parse', '--show-toplevel']);
    const commonRaw = runGit(['rev-parse', '--git-common-dir']);
    const commonDir = path.isAbsolute(commonRaw) ? path.resolve(commonRaw) : path.resolve(projectDir, commonRaw);
    let branch;
    try { branch = runGit(['symbolic-ref', '--quiet', '--short', 'HEAD']) || 'DETACHED'; } catch { branch = 'DETACHED'; }
    const headSha = runGit(['rev-parse', '--short', 'HEAD']);
    const norm = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
    const expectedCommon = norm(path.join(toplevel, '.git'));
    const kind = detectGitDirKind(toplevel);
    const isLinkedWorktree = !kind.isSubmodule && (norm(commonDir) !== expectedCommon || kind.isWorktreePointer);

    const missingPaths = [];
    const divergedPaths = [];
    if (isLinkedWorktree) {
      const wtParent = path.dirname(toplevel);
      const mainCandidate = path.join(wtParent, 'main');
      const siblingMain = fsSync.existsSync(mainCandidate) ? mainCandidate : '';
      const rootMain = siblingMain || (norm(commonDir).endsWith('/.git') ? path.dirname(commonDir) : '');
      if (rootMain && norm(rootMain) !== norm(toplevel)) {
        for (const rel of (Array.isArray(checkRelPaths) ? checkRelPaths : [])) {
          const cleanRel = String(rel || '').replace(/^[/\\]+/, '');
          if (!cleanRel || cleanRel.includes('..')) continue;
          const localFile = path.join(toplevel, cleanRel);
          const mainFile = path.join(rootMain, cleanRel);
          const localExists = fsSync.existsSync(localFile);
          const mainExists = fsSync.existsSync(mainFile);
          if (!localExists && mainExists) {
            missingPaths.push(cleanRel.replace(/\\/g, '/'));
          } else if (localExists && mainExists) {
            const localHash = sha256FileSafe(localFile);
            const mainHash = sha256FileSafe(mainFile);
            if (localHash && mainHash && localHash !== mainHash) {
              divergedPaths.push(cleanRel.replace(/\\/g, '/'));
            }
          }
        }
      }
    }

    const mismatch = missingPaths.length > 0;
    const diverged = divergedPaths.length > 0;
    let warning = '';
    if (mismatch) {
      warning = `Linked worktree (${branch}): отсутствует локально [${missingPaths.join(', ')}], но найдено в main — индекс main НЕ подмешивается автоматически.`;
    } else if (diverged) {
      warning = `Linked worktree (${branch}): файлы [${divergedPaths.join(', ')}] отличаются от main.`;
    }

    return {
      checked: true,
      inGitRepo: true,
      isLinkedWorktree,
      isSubmodule: kind.isSubmodule,
      toplevel,
      commonDir,
      branch,
      headSha,
      mismatch,
      diverged,
      missingPaths,
      divergedPaths,
      warning,
    };
  } catch {
    return { ...base, checked: true };
  }
}

/**
 * Normalizes a declarative write_set glob pattern (from 5. AIPANEL FR-043).
 * Rejects empty patterns and parent traversal ('..').
 */
export function normalizeWriteSetPattern(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/{2,}/g, '/');
  if (!cleaned) throw new Error('WRITE_SET_PATTERN_EMPTY');
  const segments = cleaned.split('/').filter((s, idx, arr) => !(s === '' && idx === arr.length - 1));
  if (segments.some((s) => s === '..' || s === '.')) {
    throw new Error(`WRITE_SET_PATTERN_TRAVERSAL:${cleaned}`);
  }
  return cleaned.toLowerCase();
}

function segmentsMayOverlap(segA, segB) {
  if (segA === segB || segA === '*' || segB === '*') return true;
  const aWild = segA.includes('*') || segA.includes('?');
  const bWild = segB.includes('*') || segB.includes('?');
  if (!aWild && !bWild) return false;
  // Polynomial literal prefix/suffix compatibility check (conservative: no false negatives, no ReDoS).
  const firstWildA = segA.search(/[*?]/);
  const firstWildB = segB.search(/[*?]/);
  if (firstWildA >= 0 && firstWildB >= 0) {
    const prefA = segA.slice(0, firstWildA);
    const prefB = segB.slice(0, firstWildB);
    const minPref = Math.min(prefA.length, prefB.length);
    if (prefA.slice(0, minPref) !== prefB.slice(0, minPref)) return false;
    const lastWildA = Math.max(segA.lastIndexOf('*'), segA.lastIndexOf('?'));
    const lastWildB = Math.max(segB.lastIndexOf('*'), segB.lastIndexOf('?'));
    const sufA = segA.slice(lastWildA + 1);
    const sufB = segB.slice(lastWildB + 1);
    const minSuf = Math.min(sufA.length, sufB.length);
    if (sufA.slice(sufA.length - minSuf) !== sufB.slice(sufB.length - minSuf)) return false;
    return true;
  }
  const pat = aWild ? segA : segB;
  const lit = aWild ? segB : segA;
  // DP wildcard match in O(len(pat) * len(lit)), zero regex backtracking.
  const n = pat.length;
  const m = lit.length;
  let prev = new Array(m + 1).fill(false);
  prev[0] = true;
  for (let i = 1; i <= n; i += 1) {
    const ch = pat[i - 1];
    const curr = new Array(m + 1).fill(false);
    if (ch === '*') {
      curr[0] = prev[0];
      for (let j = 1; j <= m; j += 1) curr[j] = prev[j] || curr[j - 1];
    } else {
      for (let j = 1; j <= m; j += 1) {
        curr[j] = prev[j - 1] && (ch === '?' || ch === lit[j - 1]);
      }
    }
    prev = curr;
  }
  return prev[m];
}

function toPatternSegments(normPattern) {
  const isDir = normPattern.endsWith('/');
  const segs = normPattern.split('/').filter(Boolean);
  if (isDir) segs.push('**');
  return segs;
}

/**
 * Returns true if two normalized write_set glob/prefix patterns may touch the same file.
 * Uses polynomial-time segment DP intersection (conservative: no false negatives, zero ReDoS).
 */
export function writeSetPatternsOverlap(patA, patB) {
  const a = normalizeWriteSetPattern(patA);
  const b = normalizeWriteSetPattern(patB);
  if (a === b || a === '*' || a === '**' || b === '*' || b === '**') return true;
  const segsA = toPatternSegments(a);
  const segsB = toPatternSegments(b);
  const n = segsA.length;
  const m = segsB.length;
  if (n > 64 || m > 64) return true; // Conservative fail-closed bound for huge patterns.
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(false));
  dp[0][0] = true;
  for (let i = 1; i <= n; i += 1) {
    if (segsA[i - 1] === '**') dp[i][0] = dp[i - 1][0];
  }
  for (let j = 1; j <= m; j += 1) {
    if (segsB[j - 1] === '**') dp[0][j] = dp[0][j - 1];
  }
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const sa = segsA[i - 1];
      const sb = segsB[j - 1];
      if (sa === '**' && sb === '**') {
        dp[i][j] = dp[i - 1][j] || dp[i][j - 1] || dp[i - 1][j - 1];
      } else if (sa === '**') {
        dp[i][j] = dp[i - 1][j] || dp[i][j - 1];
      } else if (sb === '**') {
        dp[i][j] = dp[i][j - 1] || dp[i - 1][j];
      } else {
        dp[i][j] = dp[i - 1][j - 1] && segmentsMayOverlap(sa, sb);
      }
    }
  }
  return dp[n][m];
}

/**
 * Checks declarative write_set_locks using composite `projectId:taskId` keys.
 * Fails closed on malformed lock records or invalid patterns.
 */
export function checkWriteSetConflicts(activeLocks = [], { projectId = 'default', taskId = '', writeSet = [] } = {}) {
  const targetProject = String(projectId || 'default').trim().toLowerCase();
  const selfKey = `${targetProject}:${String(taskId || '').trim().toLowerCase()}`;
  const conflicts = new Set();
  const overlaps = [];

  if (!Array.isArray(writeSet)) {
    return {
      ok: false,
      hasConflict: true,
      conflictingTasks: [selfKey],
      overlaps: [{ withTask: selfKey, reason: 'MALFORMED_CANDIDATE_WRITE_SET', candidatePattern: null, lockedPattern: null }],
    };
  }
  const candidatePatterns = [];
  for (const raw of writeSet) {
    try {
      candidatePatterns.push(normalizeWriteSetPattern(raw));
    } catch (err) {
      return {
        ok: false,
        hasConflict: true,
        conflictingTasks: [selfKey],
        overlaps: [{ withTask: selfKey, reason: err?.message || 'INVALID_CANDIDATE_PATTERN', candidatePattern: String(raw ?? ''), lockedPattern: null }],
      };
    }
  }

  for (const lock of Array.isArray(activeLocks) ? activeLocks : []) {
    if (!lock || typeof lock !== 'object') {
      conflicts.add(`${targetProject}:__malformed_lock__`);
      overlaps.push({ withTask: `${targetProject}:__malformed_lock__`, reason: 'MALFORMED_WRITE_SET_LOCK', candidatePattern: null, lockedPattern: null });
      continue;
    }
    const lockProject = String(lock.projectId || 'default').trim().toLowerCase();
    if (lockProject !== targetProject) continue;
    const lockKey = `${lockProject}:${String(lock.taskId || '').trim().toLowerCase()}`;
    if (lockKey === selfKey) continue;
    const rawList = Array.isArray(lock.writeSet)
      ? lock.writeSet
      : (typeof lock.pattern === 'string' ? [lock.pattern] : null);
    if (!rawList || rawList.length === 0) {
      conflicts.add(lockKey);
      overlaps.push({ withTask: lockKey, reason: 'MALFORMED_WRITE_SET_LOCK', candidatePattern: null, lockedPattern: null });
      continue;
    }
    const lockPatterns = [];
    let lockInvalid = false;
    for (const rawLockPat of rawList) {
      try {
        lockPatterns.push(normalizeWriteSetPattern(rawLockPat));
      } catch (err) {
        lockInvalid = true;
        conflicts.add(lockKey);
        overlaps.push({ withTask: lockKey, reason: err?.message || 'INVALID_LOCK_PATTERN', candidatePattern: null, lockedPattern: String(rawLockPat ?? '') });
      }
    }
    if (lockInvalid) continue;
    for (const cPat of candidatePatterns) {
      for (const lPat of lockPatterns) {
        if (writeSetPatternsOverlap(cPat, lPat)) {
          conflicts.add(lockKey);
          overlaps.push({ withTask: lockKey, candidatePattern: cPat, lockedPattern: lPat });
        }
      }
    }
  }

  return {
    ok: overlaps.length === 0,
    hasConflict: overlaps.length > 0,
    conflictingTasks: [...conflicts].sort(),
    overlaps,
  };
}
