import fsSync from 'node:fs';
import path from 'node:path';

const REDACTION_PATTERNS = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r\\n|\\n|[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, repl: '[REDACTED_PRIVATE_KEY]' },
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r\\n|\\n|[\s\S])*/g, repl: '[REDACTED_PRIVATE_KEY]' },
  { re: /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{64,}/gi, repl: '[REDACTED_DATA_URI]' },
  { re: /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{600,}={0,2}(?![A-Za-z0-9+/=])/g, repl: '[REDACTED_BASE64_BLOB]' },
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

const GLUED_IPV4_RE = /(?<![\d.])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d.])/g;
const IPV6_FOUR_GROUP_RE = /\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b|\b(?:[0-9a-fA-F]{1,4}:){1,4}:(?::?[0-9a-fA-F]{1,4}){1,4}\b/;
const DOMAIN_NAME_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|dev|app|ru|ai|co|local|internal|corp|lan|cloud|xyz|me)\b(?!\()/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const LOCAL_USER_PATH_RE = /(?:[A-Za-z]:\\Users\\[^\\\s"'`<>]+|\/Users\/[^/\s"'`<>]+|\/home\/[^/\s"'`<>]+)/i;
const GIT_REMOTE_CRED_RE = /^((?:https?|ssh|git):\/\/)[^/@\s]+@/i;
const TIER_A_ALLOWED_KEYS = new Set([
  'event', 'stage', 'durationMs', 'exitCode', 'count', 'status', 'schemaVersion',
]);
const TIER_R_FORBIDDEN_KEYS = new Set([
  'rawText', 'transcript', 'prompt', 'body', 'content', 'secret', 'token',
]);

/**
 * Redacts sensitive tokens, private keys (raw or JSON-escaped), data URIs,
 * long base64 blobs, and authorization headers using multi-pass rescanning.
 * @param {unknown} input
 * @returns {string}
 */
export function redactSecrets(input) {
  let text = typeof input === 'string' ? input : String(input ?? '');
  for (let pass = 0; pass < 3; pass += 1) {
    let next = text;
    for (const { re, repl } of REDACTION_PATTERNS) {
      next = next.replace(re, repl);
    }
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * Strips embedded credentials from git remote URLs while preserving host and path.
 * @param {string} url
 * @returns {string}
 */
export function sanitizeGitRemote(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  return raw.replace(GIT_REMOTE_CRED_RE, '$1[REDACTED]@');
}

function containsValidIpv4(text) {
  GLUED_IPV4_RE.lastIndex = 0;
  let m;
  while ((m = GLUED_IPV4_RE.exec(text)) !== null) {
    const parts = m[1].split('.').map(Number);
    if (parts.length === 4 && parts.every((n) => n >= 0 && n <= 255)) {
      return true;
    }
  }
  return false;
}

function containsNonNoreplyEmail(text) {
  EMAIL_RE.lastIndex = 0;
  let m;
  while ((m = EMAIL_RE.exec(text)) !== null) {
    if (String(m[1] || '').toLowerCase() !== 'users.noreply.github.com') {
      return true;
    }
  }
  return false;
}

function scanStringZeroEcho(val, fieldPath, findings) {
  if (redactSecrets(val) !== val) {
    findings.push({ klass: 'PRIVATE_KEY_OR_SECRET', path: fieldPath });
  }
  if (containsValidIpv4(val)) {
    findings.push({ klass: 'IP_ADDRESS', path: fieldPath });
  }
  if (IPV6_FOUR_GROUP_RE.test(val)) {
    findings.push({ klass: 'IPV6_ADDRESS', path: fieldPath });
  }
  if (containsNonNoreplyEmail(val)) {
    findings.push({ klass: 'EMAIL_ADDRESS', path: fieldPath });
  }
  DOMAIN_NAME_RE.lastIndex = 0;
  const domainCheck = val.replace(EMAIL_RE, '');
  if (DOMAIN_NAME_RE.test(domainCheck)) {
    findings.push({ klass: 'DOMAIN_NAME', path: fieldPath });
  }
  if (LOCAL_USER_PATH_RE.test(val)) {
    findings.push({ klass: 'LOCAL_USER_PATH', path: fieldPath });
  }
}

/**
 * Zero-echo fail-closed privacy scanner. Returns only `{ klass, path }` descriptors
 * and never echoes matched secret or PII values.
 */
export function scanZeroEchoPrivacy(input, { maxBytes = 262144, rootPath = '$' } = {}) {
  const cap = Math.max(64, Math.trunc(Number(maxBytes) || 262144));
  const findings = [];

  if (input instanceof Uint8Array || Buffer.isBuffer(input)) {
    if (input.byteLength > cap) {
      return { ok: false, truncated: true, findings: [{ klass: 'PAYLOAD_TOO_LARGE', path: rootPath }] };
    }
    let decoded;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(input);
    } catch {
      return { ok: false, truncated: false, findings: [{ klass: 'INVALID_UTF8', path: rootPath }] };
    }
    scanStringZeroEcho(decoded, rootPath, findings);
    return { ok: findings.length === 0, truncated: false, findings };
  }

  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > cap) {
      return { ok: false, truncated: true, findings: [{ klass: 'PAYLOAD_TOO_LARGE', path: rootPath }] };
    }
    scanStringZeroEcho(input, rootPath, findings);
    return { ok: findings.length === 0, truncated: false, findings };
  }

  let serializedBytes = 0;
  try {
    serializedBytes = Buffer.byteLength(JSON.stringify(input ?? null), 'utf8');
  } catch {
    return { ok: false, truncated: false, findings: [{ klass: 'UNSERIALIZABLE_PAYLOAD', path: rootPath }] };
  }
  if (serializedBytes > cap) {
    return { ok: false, truncated: true, findings: [{ klass: 'PAYLOAD_TOO_LARGE', path: rootPath }] };
  }

  const walk = (node, p, depth) => {
    if (depth > 10 || node === null || node === undefined) return;
    if (typeof node === 'string') {
      scanStringZeroEcho(node, p, findings);
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) walk(node[i], `${p}[${i}]`, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, `${p}.${k}`, depth + 1);
    }
  };
  walk(input, rootPath, 0);
  return { ok: findings.length === 0, truncated: false, findings };
}

/**
 * Separates minimal Tier A telemetry (strict key allowlist, zero PII) from
 * Tier R diagnostic payloads (requires explicit consent and clean zero-echo scan).
 */
export function validateTelemetryPayloadTier({ payload, tier = 'A', consentGranted = false, maxBytes = 262144 } = {}) {
  const safeTier = String(tier || 'A').toUpperCase();
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, tier: safeTier, reason: 'PAYLOAD_MUST_BE_OBJECT', findings: [] };
  }
  if (safeTier === 'A') {
    const keys = Object.keys(payload);
    const disallowed = keys.filter((k) => !TIER_A_ALLOWED_KEYS.has(k));
    if (disallowed.length > 0) {
      return { ok: false, tier: 'A', reason: 'DISALLOWED_TIER_A_KEYS', disallowedKeys: disallowed, findings: [] };
    }
    const scan = scanZeroEchoPrivacy(payload, { maxBytes });
    if (!scan.ok) {
      return { ok: false, tier: 'A', reason: 'PRIVACY_SCAN_FAILED', findings: scan.findings };
    }
    return { ok: true, tier: 'A', findings: [] };
  }
  if (safeTier === 'R') {
    if (consentGranted !== true) {
      return { ok: false, tier: 'R', reason: 'CONSENT_REQUIRED', findings: [] };
    }
    const rawKeys = Object.keys(payload).filter((k) => TIER_R_FORBIDDEN_KEYS.has(k));
    if (rawKeys.length > 0) {
      return { ok: false, tier: 'R', reason: 'RAW_TEXT_RETENTION_FORBIDDEN', disallowedKeys: rawKeys, findings: [] };
    }
    const scan = scanZeroEchoPrivacy(payload, { maxBytes });
    if (!scan.ok) {
      return { ok: false, tier: 'R', reason: 'PRIVACY_SCAN_FAILED', findings: scan.findings };
    }
    return { ok: true, tier: 'R', findings: [] };
  }
  return { ok: false, tier: safeTier, reason: 'UNKNOWN_TELEMETRY_TIER', findings: [] };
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
