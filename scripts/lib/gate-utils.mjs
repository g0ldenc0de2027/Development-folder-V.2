/**
 * Shared pure Node 24 stdlib helpers for DF verification gates (`scripts/verify-*.mjs`, `scripts/df-defect-immunity.mjs`).
 * Zero external dependencies.
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.index', '.worktrees']);

/**
 * Build a child-process env with inherited Git controls stripped so nested `git` calls
 * launched inside `.githooks/*` or worktrees target the explicit repository, not caller overrides.
 */
export function cleanGitEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) delete env[key];
  }
  return env;
}

/**
 * Read a UTF-8 text file stripping an optional leading BOM. Returns `null` if missing or unreadable.
 */
export function readUtf8StripBom(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

/**
 * Read and parse a JSON file safely, stripping an optional UTF-8 BOM.
 * Returns `fallback` when missing, or `{ __parseError: msg }` if `fallback === undefined` on parse error.
 */
export function readJsonSafe(filePath, fallback = null) {
  const txt = readUtf8StripBom(filePath);
  if (txt === null) return fallback;
  try {
    return JSON.parse(txt);
  } catch {
    return fallback;
  }
}

/**
 * Recursively collect files under `dir` matching `predicate(fullPath, entryName)`.
 */
export function walkRepoFiles(dir, predicate = () => true, { skipDirs = DEFAULT_SKIP_DIRS } = {}) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory() && skipDirs.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkRepoFiles(full, predicate, { skipDirs }));
    } else if (ent.isFile() && predicate(full, ent.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Convert `filePath` to a POSIX relative path under `repoRoot`.
 */
export function relPosix(repoRoot, filePath) {
  return path.relative(repoRoot, filePath).replace(/\\/g, '/');
}

/**
 * Read `--flag value` from a CLI argv array.
 */
export function parseFlagValue(args, flag, fallback = '') {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length && args[idx + 1]) {
    return String(args[idx + 1]);
  }
  return fallback;
}
