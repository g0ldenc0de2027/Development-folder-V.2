import fsSync from 'node:fs';
import path from 'node:path';

const REDACTION_PATTERNS = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, repl: '[REDACTED_PRIVATE_KEY]' },
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/g, repl: '[REDACTED_PRIVATE_KEY]' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{16,}/g, repl: '[REDACTED_GH_TOKEN]' },
  { re: /\bgh[pousr]_[A-Za-z0-9_]{12,}/g, repl: '[REDACTED_GH_TOKEN]' },
  { re: /\bsk_live_[A-Za-z0-9]{16,}/g, repl: '[REDACTED_STRIPE_KEY]' },
  { re: /\bsk-proj-[A-Za-z0-9_-]{16,}/g, repl: '[REDACTED_API_KEY]' },
  { re: /\bsk-[A-Za-z0-9_-]{16,}/g, repl: '[REDACTED_API_KEY]' },
  { re: /\bhf_[A-Za-z0-9]{20,}/g, repl: '[REDACTED_HF_TOKEN]' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, repl: '[REDACTED_SLACK_TOKEN]' },
  { re: /\bglpat-[A-Za-z0-9_-]{16,}/g, repl: '[REDACTED_GITLAB_TOKEN]' },
  { re: /\bnpm_[A-Za-z0-9]{20,}/g, repl: '[REDACTED_NPM_TOKEN]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, repl: '[REDACTED_AWS_KEY]' },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, repl: '[REDACTED_GOOGLE_KEY]' },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, repl: '[REDACTED_JWT]' },
  { re: /(Bearer\s+)[A-Za-z0-9._\-+/=]{12,}/gi, repl: '$1[REDACTED_BEARER]' },
  { re: /(Authorization\s*:\s*Basic\s+)[A-Za-z0-9+/=]{8,}/gi, repl: '$1[REDACTED_BASIC_AUTH]' },
  { re: /((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, repl: '$1[REDACTED_COOKIE]' },
  { re: /((?:x-codeium-csrf-token|x-antigravity-csrf-token|ANTIGRAVITY_CSRF_TOKEN)\s*[:=]\s*["']?)[^\s"';,}]+/gi, repl: '$1[REDACTED_CSRF]' },
  { re: /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql):\/\/)[^\s"'`<>]+/gi, repl: '$1[REDACTED_CONNECTION_URI]' },
  { re: /(\b[A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN)["']?\s*[:=]\s*)"(?:\\.|[^"\\\r\n])*(?:"|$)/gi, repl: '$1"[REDACTED]"' },
  { re: /(\b[A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN)["']?\s*[:=]\s*)'(?:\\.|[^'\\\r\n])*(?:'|$)/gi, repl: "$1'[REDACTED]'" },
  { re: /(\b[A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN)["']?\s*[:=]\s*["']?)[^\s"';\r\n,}]+/gi, repl: '$1[REDACTED]' },
];

/**
 * Redacts sensitive tokens, private keys, and authorization headers from text payloads.
 * @param {unknown} input
 * @returns {string}
 */
export function redactSecrets(input) {
  let text = typeof input === 'string' ? input : String(input ?? '');
  for (const { re, repl } of REDACTION_PATTERNS) {
    text = text.replace(re, repl);
  }
  return text;
}

function resolveRealPathWithMissingTail(targetPath) {
  let cur = path.resolve(targetPath);
  const tail = [];
  while (!fsSync.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  let realBase = cur;
  if (fsSync.existsSync(cur)) {
    try {
      realBase = fsSync.realpathSync.native ? fsSync.realpathSync.native(cur) : fsSync.realpathSync(cur);
    } catch {
      realBase = cur;
    }
  }
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

/**
 * Resolves a candidate relative path inside a root directory, rejecting traversal and symlink/junction escapes.
 * @param {string} rootDir
 * @param {string} relPath
 * @returns {string}
 */
export function resolveScopedPath(rootDir, relPath) {
  if (!rootDir || typeof rootDir !== 'string') {
    throw new Error('INVALID_ROOT_DIR');
  }
  if (!relPath || typeof relPath !== 'string' || relPath.includes('\0')) {
    throw new Error('INVALID_RELATIVE_PATH');
  }
  if (path.isAbsolute(relPath)) {
    throw new Error('PATH_OUTSIDE_ROOT');
  }
  const normalizedRoot = path.resolve(rootDir);
  const candidate = path.resolve(normalizedRoot, relPath);
  const relative = path.relative(normalizedRoot, candidate);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('PATH_OUTSIDE_ROOT');
  }
  const realRoot = resolveRealPathWithMissingTail(normalizedRoot);
  const realCandidate = resolveRealPathWithMissingTail(candidate);
  const realRel = path.relative(realRoot, realCandidate);
  if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    throw new Error('PATH_OUTSIDE_ROOT');
  }
  return candidate;
}

/**
 * Verifies that an absolute or relative path resolves (with symlinks/junctions resolved) within at least one allowed root.
 * @param {string} targetPath
 * @param {string[]} allowedRoots
 * @returns {string}
 */
export function assertPathWithinRoots(targetPath, allowedRoots = []) {
  if (!targetPath || typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new Error('INVALID_TARGET_ROOT');
  }
  const absTarget = path.resolve(targetPath);
  const realTarget = resolveRealPathWithMissingTail(absTarget);
  for (const root of allowedRoots) {
    if (!root || typeof root !== 'string') continue;
    const realRoot = resolveRealPathWithMissingTail(path.resolve(root));
    const rel = path.relative(realRoot, realTarget);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      return absTarget;
    }
  }
  throw new Error('PATH_OUTSIDE_ROOT');
}

/**
 * Normalizes repository relative path separators and trims leading './'.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRepoPath(rawPath) {
  const cleaned = String(rawPath ?? '')
    .replace(/\\/g, '/')
    .trim();
  if (!cleaned) return '';
  const normalized = path.posix.normalize(cleaned).replace(/^\.\//, '');
  return normalized === '.' ? '' : normalized;
}
