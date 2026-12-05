import path from 'node:path';

const REDACTION_PATTERNS = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, repl: '[REDACTED_PRIVATE_KEY]' },
  { re: /\bgh[pousr]_[A-Za-z0-9_]{12,}/g, repl: '[REDACTED_GH_TOKEN]' },
  { re: /\bsk-[A-Za-z0-9_-]{16,}/g, repl: '[REDACTED_API_KEY]' },
  { re: /(Bearer\s+)[A-Za-z0-9._\-+/=]{12,}/gi, repl: '$1[REDACTED_BEARER]' },
  { re: /((?:x-codeium-csrf-token|x-antigravity-csrf-token|ANTIGRAVITY_CSRF_TOKEN)\s*[:=]\s*["']?)[^\s"';,}]+/gi, repl: '$1[REDACTED_CSRF]' },
  { re: /(\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)\s*=\s*["']?)[^\s"';\r\n]+/g, repl: '$1[REDACTED]' },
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

/**
 * Resolves a candidate relative path inside a root directory, rejecting traversal attempts.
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
  return candidate;
}

/**
 * Normalizes repository relative path separators and trims leading './'.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRepoPath(rawPath) {
  return String(rawPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();
}
