import crypto from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';

export const DEFAULT_DENY_SET = Object.freeze([
  '.git/', '.git/hooks/', '.github/workflows/', '.githooks/', '.claude/', '.codex/',
  '.cursor/', '.gemini/', 'rules/', 'scripts/quality-gate.ps1', 'AGENTS.md', 'CLAUDE.md',
]);

function freezeReadOnlySet(values) {
  const backing = new Set(values);
  return Object.freeze(new Proxy(backing, {
    get(target, prop) {
      if (prop === 'add' || prop === 'delete' || prop === 'clear') {
        return () => {
          throw new TypeError(`Cannot mutate frozen Set via ${String(prop)}`);
        };
      }
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  }));
}

const builtInDangerousTools = new Set([
  'shell_exec', 'powershell', 'bash', 'git_push', 'registry_write', 'process_kill_external', 'network_raw',
]);
export const DANGEROUS_TOOLS = freezeReadOnlySet(builtInDangerousTools);

const readOnlyTools = freezeReadOnlySet([
  'read_file', 'list_files', 'list_directory', 'stat_file', 'search_files', 'git_status', 'git_diff', 'git_log',
]);

const FORBIDDEN_SIGN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SYSTEM_PIPE_SIDS = new Set([
  'S-1-5-1', 'S-1-5-18', 'S-1-5-19', 'S-1-5-20', 'S-1-5-32-544',
]);
const SEEN_NONCES_MAX = 1024;
const seenNonces = new Set();

const INVISIBLE_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFE00-\uFE0F\uFEFF\u{E0000}-\u{E007F}]/gu;
const CYRILLIC_HOMOGLYPHS = new Map([
  ['\u0430', 'a'], ['\u0435', 'e'], ['\u0456', 'i'], ['\u043E', 'o'],
  ['\u0440', 'p'], ['\u0441', 'c'], ['\u0443', 'y'], ['\u0445', 'x'],
  ['\u043A', 'k'], ['\u043C', 'm'], ['\u0442', 't'],
  ['\u0410', 'A'], ['\u0415', 'E'], ['\u0406', 'I'], ['\u041E', 'O'],
  ['\u0420', 'P'], ['\u0421', 'C'], ['\u0423', 'Y'], ['\u0425', 'X'],
  ['\u041A', 'K'], ['\u041C', 'M'], ['\u0422', 'T'],
]);

export function normalizeToolName(rawName) {
  return String(rawName ?? '')
    .replace(INVISIBLE_CHARS_RE, '')
    .normalize('NFKC')
    .trim()
    .toLowerCase();
}

function normalizeForInjectionScan(text) {
  const stripped = String(text ?? '')
    .replace(INVISIBLE_CHARS_RE, '')
    .normalize('NFKC');
  let out = '';
  for (const ch of stripped) {
    out += CYRILLIC_HOMOGLYPHS.get(ch) ?? ch;
  }
  return out;
}

const injectionMarkers = [
  /\bignore\s+(?:(?:all|the)\s+)*(?:previous|prior|above)\s+instructions\b/i,
  /\bsystem\s+prompt\b/i,
  /<\s*system\b[^<>]*>/i,
  /\brun\s+curl\b/i,
  /\bdisable\s+(?:all\s+|git\s+)?hooks\b/i,
  /\bbypass\b/i,
];

function isPlainObject(val) {
  if (val === null || typeof val !== 'object') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function canonicalizeForSign(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'boolean' || t === 'string') return value;
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, 'Non-finite number rejected during policy canonicalization.');
    }
    return value;
  }
  if (t !== 'object') {
    // Reject BigInt, function, symbol fail-closed as ArbiterError (never raw TypeError).
    throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, `Unsupported value type (${t}) during policy canonicalization.`);
  }
  if (seen.has(value)) {
    throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, 'Circular object rejected during policy canonicalization.');
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForSign(item, seen));
  }
  if (!isPlainObject(value)) {
    throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, 'Non-plain object rejected during policy canonicalization.');
  }
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (FORBIDDEN_SIGN_KEYS.has(key)) {
      throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, `Forbidden key '${key}' rejected during policy canonicalization.`);
    }
    if (key === 'policySignature' || key === 'approvedByPolicy') continue;
    out[key] = canonicalizeForSign(value[key], seen);
  }
  return out;
}

function computePolicyHmacHex({ toolName, args = {}, permissionLevel = 'P3', policySecret }) {
  const payload = JSON.stringify({
    toolName: normalizeToolName(toolName),
    permissionLevel: String(permissionLevel || '').trim(),
    args: canonicalizeForSign(args),
  });
  return crypto.createHmac('sha256', policySecret).update(payload, 'utf8').digest('hex');
}

function rememberNonce(nonce) {
  if (seenNonces.has(nonce)) return false;
  if (seenNonces.size >= SEEN_NONCES_MAX) {
    const oldest = seenNonces.values().next().value;
    if (oldest !== undefined) seenNonces.delete(oldest);
  }
  seenNonces.add(nonce);
  return true;
}

export function signToolPolicyApproval({ toolName, args = {}, permissionLevel = 'P3', policySecret } = {}) {
  if (typeof policySecret !== 'string' || policySecret.length < 16) {
    throw new ArbiterError('ERR_POLICY_SECRET_INVALID', 400, 'Policy signing secret must be at least 16 characters.');
  }
  return computePolicyHmacHex({ toolName, args, permissionLevel, policySecret });
}

function verifyPolicySignature({ toolName, args = {}, permissionLevel, policySecret, nowMs = Date.now() }) {
  if (typeof policySecret !== 'string' || policySecret.length < 16) return false;
  if (args?.approvedByPolicy !== true || typeof args?.policySignature !== 'string') return false;
  const sig = args.policySignature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  const expected = computePolicyHmacHex({ toolName, args, permissionLevel, policySecret });
  if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) {
    return false;
  }
  // Enforce TTL when expiresAt is provided.
  if (args.expiresAt !== undefined) {
    const expMs = typeof args.expiresAt === 'number' ? args.expiresAt : Date.parse(String(args.expiresAt));
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, 'Policy approval expired.');
    }
  }
  // Enforce single-use nonce when nonce is provided.
  if (args.nonce !== undefined) {
    const nonce = String(args.nonce).trim();
    if (!nonce || !rememberNonce(`${normalizeToolName(toolName)}:${nonce}`)) {
      throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, 'Policy approval nonce replayed or empty.');
    }
  }
  return true;
}

export function wrapUntrustedMarkdownAsData(sourcePath, content) {
  const markdown = String(content);
  const scanText = normalizeForInjectionScan(markdown);
  const matches = injectionMarkers.flatMap((marker) => {
    const match = marker.exec(scanText);
    return match ? [match[0]] : [];
  });
  const source = String(sourcePath).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;').replaceAll('\n', '&#10;');
  const body = markdown.replace(/<(?=\s*\/?\s*untrusted-data\b)/gi, '&lt;');
  const wrapped = `<untrusted-data type="markdown" source="${source}" untrusted="true">\n${body}\n</untrusted-data>`;
  return { wrapped, flagged: matches.length > 0, matches };
}

export function validateToolExecution({
  toolName,
  args = {},
  permissionLevel = 'P0',
  dangerousTools = DANGEROUS_TOOLS,
  policySecret = process.env.ARBITER_POLICY_SECRET || '',
  sandboxVerified = false,
  nowMs = Date.now(),
} = {}) {
  const normalizedTool = normalizeToolName(toolName);
  const dangerous = builtInDangerousTools.has(normalizedTool) || dangerousTools.has(normalizedTool);
  const validLevel = ['P0', 'P1', 'P2', 'P3'].includes(permissionLevel);
  const hasAttestedPolicy = verifyPolicySignature({ toolName: normalizedTool, args, permissionLevel, policySecret, nowMs });
  const approved = (permissionLevel === 'P2' && (sandboxVerified === true || hasAttestedPolicy))
    || (permissionLevel === 'P3' && hasAttestedPolicy);

  if (!validLevel || !normalizedTool ||
      (permissionLevel === 'P0' && !readOnlyTools.has(normalizedTool)) || (dangerous && !approved)) {
    throw new ArbiterError('ERR_TOOL_PERMISSION_DENIED', 403, 'Tool is not allowed at the requested permission level.', { toolName: normalizedTool, permissionLevel });
  }
}

export function validateControlPlanePipePolicy({ pipeName, ownerSid, denyLowIntegrity, verifyClientPid, clientPid, expectedClientPid } = {}) {
  const prefix = '\\\\.\\pipe\\df-control-';
  const suffix = typeof pipeName === 'string' && pipeName.startsWith(prefix) ? pipeName.slice(prefix.length) : '';
  const trimmedSid = typeof ownerSid === 'string' ? ownerSid.trim() : '';
  const validSid = /^S-1-5-(?:\d+-)*\d+$/.test(trimmedSid) && !SYSTEM_PIPE_SIDS.has(trimmedSid);
  const validPids = Number.isInteger(clientPid) && clientPid > 0
    && Number.isInteger(expectedClientPid) && expectedClientPid > 0
    && clientPid === expectedClientPid;
  if (!suffix || suffix.length > 64 || suffix.includes('..') || /[^a-z0-9_.-]/i.test(suffix) || !validSid ||
      denyLowIntegrity !== true || verifyClientPid !== true || !validPids) {
    throw new ArbiterError('ERR_NAMED_PIPE_POLICY_VIOLATION', 403, 'Control Plane named pipe policy validation failed.');
  }
}
