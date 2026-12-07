import fs from 'node:fs/promises';
import path from 'node:path';
import { ArbiterError } from '../ledger/db.mjs';

export const DEFAULT_FORBIDDEN_AI_PREFIXES = Object.freeze(['.claude/', '.codex/', '.cursor/', '.gemini/']);

export function normalizeRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.includes('\0')) {
    throw new ArbiterError('ERR_INVALID_PATH', 400, 'Expected a path without NUL bytes.');
  }
  const normalized = relPath.replaceAll('\\', '/').replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '');
  if (!normalized) {
    throw new ArbiterError('ERR_INVALID_PATH', 400, 'Path must not be empty.');
  }
  return normalized;
}

function matchesSegment(segment, pattern) {
  let reachable = new Uint8Array(segment.length + 1);
  reachable[0] = 1;
  for (let index = 0; index < pattern.length; index++) {
    const next = new Uint8Array(segment.length + 1);
    const star = pattern[index] === '*';
    next[0] = star ? reachable[0] : 0;
    for (let end = 1; end <= segment.length; end++) {
      next[end] = star ? reachable[end] || next[end - 1] : reachable[end - 1] && segment[end - 1] === pattern[index];
    }
    reachable = next;
  }
  return reachable[segment.length] === 1;
}

export function matchesPathRule(relPath, rule) {
  let candidate = normalizeRelPath(relPath).replace(/\/$/, '');
  let pattern = normalizeRelPath(rule);
  const directoryPrefix = pattern.endsWith('/');
  pattern = pattern.replace(/\/$/, '');
  if (process.platform === 'win32') {
    candidate = candidate.toLowerCase();
    pattern = pattern.toLowerCase();
  }
  if (!pattern) return false;
  if (!pattern.includes('*')) return candidate === pattern || candidate.startsWith(`${pattern}/`);

  // Track reachable segment boundaries instead of backtracking over globstars.
  const segments = candidate.split('/');
  let reachable = new Uint8Array(segments.length + 1);
  reachable[0] = 1;
  for (const part of pattern.split('/')) {
    const next = new Uint8Array(segments.length + 1);
    if (part === '**') {
      next[0] = reachable[0];
      for (let end = 1; end <= segments.length; end++) next[end] = reachable[end] || next[end - 1];
    } else {
      for (let end = 1; end <= segments.length; end++) {
        if (reachable[end - 1]) next[end] = Number(matchesSegment(segments[end - 1], part));
      }
    }
    reachable = next;
  }
  return directoryPrefix ? reachable.includes(1, 1) : reachable[segments.length] === 1;
}

const forbiddenPrefixes = [...DEFAULT_FORBIDDEN_AI_PREFIXES, '.work/'];

export function assertNoForbiddenAiConfigPaths(changedPaths = []) {
  for (const relPath of changedPaths) {
    if (forbiddenPrefixes.some((rule) => matchesPathRule(relPath, rule))) {
      throw new ArbiterError('ERR_FORBIDDEN_AI_CONFIG_PATH', 403, 'Changes to local AI configuration are forbidden.', { relPath });
    }
  }
}

function isOutside(relative) {
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

export async function assertSafeWorktreePath(rootDir, targetPath, { writeSet = null, denySet = [] } = {}) {
  const root = path.resolve(rootDir);
  const rootReal = await fs.realpath(root);
  normalizeRelPath(targetPath);
  const absPath = path.resolve(root, targetPath.replaceAll('\\', '/'));
  const relative = path.relative(root, absPath);
  if (isOutside(relative)) {
    throw new ArbiterError('ERR_PATH_ESCAPE', 403, 'Target escapes the worktree.');
  }
  const relPath = normalizeRelPath(relative);
  const segments = relative.split(path.sep);
  if (process.platform === 'win32' && segments.some((segment) => segment.includes(':') || /[. ]$/.test(segment))) {
    throw new ArbiterError('ERR_INVALID_PATH', 400, 'Ambiguous Windows path segment.');
  }

  let current = root;
  let canonical = rootReal;
  let existing = 0;
  for (const segment of segments) {
    current = path.join(current, segment);
    let stats;
    try {
      stats = await fs.lstat(current);
    } catch (error) {
      if (error.code === 'ENOENT') break;
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new ArbiterError('ERR_SYMLINK_OR_JUNCTION_BLOCKED', 403, 'Symbolic links and junctions are forbidden.', { relPath });
    }
    canonical = await fs.realpath(current);
    if (isOutside(path.relative(rootReal, canonical))) {
      throw new ArbiterError('ERR_REALPATH_ESCAPE', 403, 'Resolved target escapes the worktree.', { relPath });
    }
    existing++;
  }

  const canonicalRel = normalizeRelPath(path.join(path.relative(rootReal, canonical), ...segments.slice(existing)));
  const policyPaths = [relPath, canonicalRel];
  if (policyPaths.some((candidate) => denySet.some((rule) => matchesPathRule(candidate, rule)))) {
    throw new ArbiterError('ERR_DENY_SET_VIOLATION', 403, 'Target matches a deny-set rule.', { relPath });
  }
  assertNoForbiddenAiConfigPaths(policyPaths);
  if (Array.isArray(writeSet) && !policyPaths.every((candidate) => writeSet.some((rule) => matchesPathRule(candidate, rule)))) {
    throw new ArbiterError('ERR_WRITE_SET_VIOLATION', 403, 'Target is outside the write set.', { relPath });
  }
  return { absPath, relPath };
}

export function formatShortAsciiWorktreePath(baseDir, taskId) {
  if (typeof taskId !== 'string' || !/^T-[0-9]{3,}$/.test(taskId)) {
    throw new ArbiterError('ERR_INVALID_TASK_ID', 400, 'Expected a task ID in T-NNN format.');
  }
  return path.join(baseDir, taskId);
}
