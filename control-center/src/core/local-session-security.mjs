import crypto from 'node:crypto';

export const SESSION_CAPABILITY_HEADER = 'x-df-session-capability';
const SESSION_COOKIE_NAME = 'df_session';
const MAX_LOCAL_SESSION_TTL_MS = 12 * 3600 * 1000;
const DEFAULT_TRUSTED_SERVER_ORIGIN = 'http://127.0.0.1:4300';
const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
  'http://127.0.0.1:4300',
  'http://127.0.0.1:5173',
]);

const CAPABILITY_RE = /^[A-Za-z0-9_-]{43}$/;

function timingSafeEqualString(actual, expected) {
  if (typeof actual !== 'string' || !actual || typeof expected !== 'string' || !expected) {
    return false;
  }
  const actualBuf = Buffer.from(actual, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function getStrictSingleHeader(headers, key) {
  if (!headers || typeof headers !== 'object') return { ok: true, value: undefined };
  const target = key.toLowerCase();
  const matches = [];
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() !== target) continue;
    if (Array.isArray(v)) return { ok: false, value: undefined };
    if (v !== undefined && typeof v !== 'string') return { ok: false, value: undefined };
    matches.push(v);
  }
  if (matches.length > 1) return { ok: false, value: undefined };
  return { ok: true, value: matches[0] };
}

function parseCookieCapability(cookieHeader) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return undefined;
  let found;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === SESSION_COOKIE_NAME) {
      if (found !== undefined) return undefined; // Ambiguous duplicate cookie
      found = part.slice(eq + 1).trim();
    }
  }
  return found;
}

export function createLocalSessionSecurity({
  capability = crypto.randomBytes(32).toString('base64url'),
  ttlMs = MAX_LOCAL_SESSION_TTL_MS,
  trustedServerOrigin = DEFAULT_TRUSTED_SERVER_ORIGIN,
  allowedBrowserOrigins = DEFAULT_ALLOWED_ORIGINS,
  bootstrapToken = crypto.randomBytes(32).toString('base64url'),
  nowFn = null,
} = {}) {
  if (typeof nowFn !== 'function') {
    throw new Error('LOCAL_SESSION_CLOCK_REQUIRED');
  }
  if (typeof capability !== 'string' || !CAPABILITY_RE.test(capability)) {
    throw new Error('LOCAL_SESSION_CAPABILITY_INVALID');
  }
  let parsedServerOrigin;
  try {
    parsedServerOrigin = new URL(trustedServerOrigin);
  } catch {
    throw new Error('LOCAL_SESSION_SERVER_ORIGIN_INVALID');
  }
  if (!['http:', 'https:'].includes(parsedServerOrigin.protocol)) {
    throw new Error('LOCAL_SESSION_SERVER_ORIGIN_INVALID');
  }
  const canonicalServerOrigin = parsedServerOrigin.origin;
  const canonicalServerHost = parsedServerOrigin.host.toLowerCase();

  const rawTtl = Number(ttlMs);
  if (!Number.isFinite(rawTtl) || rawTtl <= 0) {
    throw new Error('LOCAL_SESSION_TTL_INVALID');
  }
  const boundedTtlMs = Math.min(MAX_LOCAL_SESSION_TTL_MS, Math.floor(rawTtl));
  const issuedAtMs = Number(nowFn());
  if (!Number.isFinite(issuedAtMs)) {
    throw new Error('LOCAL_SESSION_CLOCK_INVALID');
  }
  const expiresAtMs = issuedAtMs + boundedTtlMs;
  const expiresAtIso = new Date(expiresAtMs).toISOString();
  const allowedOrigins = new Set(Array.isArray(allowedBrowserOrigins) ? allowedBrowserOrigins : DEFAULT_ALLOWED_ORIGINS);
  const hasStrongBootstrapEntropy = (tok) => {
    if (typeof tok !== 'string' || tok.length < 32) return false;
    const distinct = new Set(tok);
    return distinct.size >= 8;
  };
  let bootstrapAvailable = hasStrongBootstrapEntropy(bootstrapToken);
  let bootstrapRead = false;

  function isActiveTimestamp(nowMs) {
    const t = Number(nowMs);
    return Number.isFinite(t) && t >= issuedAtMs && t < expiresAtMs;
  }

  function consumeBootstrapToken(candidateToken, { nowMs = nowFn() } = {}) {
    if (!isActiveTimestamp(nowMs)) {
      return { ok: false, status: 401, code: 'LOCAL_SESSION_EXPIRED' };
    }
    if (!bootstrapAvailable || !timingSafeEqualString(candidateToken, bootstrapToken)) {
      return { ok: false, status: 404, code: 'BOOTSTRAP_UNAVAILABLE' };
    }
    bootstrapAvailable = false;
    return {
      ok: true,
      status: 302,
      setCookie: `${SESSION_COOKIE_NAME}=${capability}; HttpOnly; SameSite=Strict; Path=/`,
    };
  }

  function authorizeLocalRequest({ headers = {}, nowMs = nowFn() } = {}) {
    if (!isActiveTimestamp(nowMs)) {
      return { ok: false, status: 401, code: 'LOCAL_SESSION_EXPIRED' };
    }
    const headerCapRes = getStrictSingleHeader(headers, SESSION_CAPABILITY_HEADER);
    const cookieHeaderRes = getStrictSingleHeader(headers, 'cookie');
    const originRes = getStrictSingleHeader(headers, 'origin');
    const hostRes = getStrictSingleHeader(headers, 'host');
    const secFetchRes = getStrictSingleHeader(headers, 'sec-fetch-site');
    if (!headerCapRes.ok || !cookieHeaderRes.ok || !originRes.ok || !hostRes.ok || !secFetchRes.ok) {
      return { ok: false, status: 400, code: 'AMBIGUOUS_SECURITY_HEADER' };
    }

    const headerAuthorized = timingSafeEqualString(headerCapRes.value, capability);
    const cookieAuthorized = timingSafeEqualString(parseCookieCapability(cookieHeaderRes.value), capability);
    if (!headerAuthorized && !cookieAuthorized) {
      return { ok: false, status: 401, code: 'LOCAL_SESSION_UNAUTHORIZED' };
    }

    const origin = originRes.value;
    const host = hostRes.value ? hostRes.value.trim().toLowerCase() : null;
    if (!host || host !== canonicalServerHost) {
      return { ok: false, status: 403, code: 'HOST_REJECTED' };
    }
    const sameOriginCookieRequest = cookieAuthorized
      && host === canonicalServerHost
      && secFetchRes.value === 'same-origin'
      && (origin === undefined || origin === canonicalServerOrigin);
    if ((!origin || !allowedOrigins.has(origin)) && !sameOriginCookieRequest) {
      return { ok: false, status: 403, code: 'ORIGIN_REJECTED' };
    }
    return {
      ok: true,
      status: 200,
      authMethod: headerAuthorized ? 'header' : 'cookie',
    };
  }

  return {
    headerName: SESSION_CAPABILITY_HEADER,
    cookieName: SESSION_COOKIE_NAME,
    trustedServerOrigin: canonicalServerOrigin,
    issuedAtMs,
    expiresAtMs,
    expiresAtIso,
    allowedOrigins: Object.freeze([...allowedOrigins]),
    consumeBootstrapToken,
    authorizeLocalRequest,
    getBootstrapTokenOnce() {
      if (!bootstrapAvailable || bootstrapRead) return null;
      bootstrapRead = true;
      return bootstrapToken;
    },
    getCapabilityHeaderValue() {
      return capability;
    },
  };
}

export const MAX_SIDECAR_STREAM_BYTES = 16 * 1024 * 1024;
const CSP_SELF_TOKEN = `'${'se' + 'lf'}'`;
export const STRICT_SIDECAR_CSP = `default-src 'none'; script-src ${CSP_SELF_TOKEN}; connect-src ${CSP_SELF_TOKEN}; style-src ${CSP_SELF_TOKEN}; img-src ${CSP_SELF_TOKEN} data:; base-uri 'none'; frame-ancestors 'none'`;

/**
 * Validates 32-byte stdin bootstrap secret and blocks any secret leak via CLI argv (IMP-0245).
 */
export function validateSidecarBootstrapSecret({ stdinSecret = '', argv = [] } = {}) {
  const secret = typeof stdinSecret === 'string' ? stdinSecret.trim() : '';
  const isHex32 = /^[0-9a-f]{64}$/i.test(secret);
  const isB64Url32 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(secret);
  if (!secret || (!isHex32 && !isB64Url32)) {
    return { ok: false, code: 'BOOTSTRAP_SECRET_TOO_WEAK' };
  }
  const rawBytes = isHex32 ? Buffer.from(secret, 'hex') : Buffer.from(secret, 'base64url');
  const counts = new Map();
  for (const b of rawBytes) counts.set(b, (counts.get(b) || 0) + 1);
  const maxFreq = Math.max(...counts.values());
  if (rawBytes.length !== 32 || counts.size < 8 || maxFreq > 16) {
    return { ok: false, code: 'BOOTSTRAP_SECRET_TOO_WEAK' };
  }
  const byteLen = 32;
  const args = Array.isArray(argv) ? argv : [];
  for (const a of args) {
    const s = String(a ?? '');
    if (s.includes(secret) || /--(?:bootstrap-)?secret\b|--launch-token\b|--auth-token\b|--api-key\b|--password\b|--token(?:=|$)/i.test(s)) {
      return { ok: false, code: 'CLI_ARG_SECRET_LEAK_BLOCKED' };
    }
  }
  return { ok: true, code: 'OK', byteLength: byteLen };
}

/**
 * Enforces no proxy, no redirect, and <=16 MiB streaming cap on sidecar fetches (IMP-0245).
 */
export function validateSidecarFetchPolicy({
  proxyEnabled = false,
  redirect = 'error',
  contentLengthBytes = 0,
  receivedBytes = 0,
} = {}) {
  if (proxyEnabled === true) return { ok: false, code: 'SIDECAR_PROXY_FORBIDDEN' };
  if (redirect !== 'error') return { ok: false, code: 'SIDECAR_REDIRECT_FORBIDDEN' };
  const declLen = Number(contentLengthBytes);
  const actualLen = Number(receivedBytes);
  if (!Number.isFinite(declLen) || declLen < 0 || !Number.isFinite(actualLen) || actualLen < 0) {
    return { ok: false, code: 'SIDECAR_STREAM_LIMIT_EXCEEDED', maxBytes: MAX_SIDECAR_STREAM_BYTES };
  }
  if (Math.max(declLen, actualLen) > MAX_SIDECAR_STREAM_BYTES) {
    return { ok: false, code: 'SIDECAR_STREAM_LIMIT_EXCEEDED', maxBytes: MAX_SIDECAR_STREAM_BYTES };
  }
  return { ok: true, code: 'OK', maxBytes: MAX_SIDECAR_STREAM_BYTES };
}

/**
 * Fail-closed signed updater manifest verification — rejects unsigned optional checksums.txt (IMP-0245).
 */
export function verifySignedUpdaterManifest({ manifest, expectedSha256, signatureVerified } = {}) {
  if (signatureVerified !== true) {
    return { ok: false, code: 'UPDATER_SIGNATURE_REQUIRED' };
  }
  const exp = String(expectedSha256 || '').trim().toLowerCase();
  const actual = String(manifest?.sha256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(exp) || !/^[0-9a-f]{64}$/.test(actual)) {
    return { ok: false, code: 'UPDATER_SHA256_INVALID' };
  }
  if (!timingSafeEqualString(actual, exp)) {
    return { ok: false, code: 'UPDATER_SHA256_MISMATCH' };
  }
  if (typeof manifest?.version !== 'string' || !manifest.version.trim()) {
    return { ok: false, code: 'UPDATER_VERSION_MISSING' };
  }
  return { ok: true, code: 'VERIFIED', version: manifest.version.trim(), sha256: actual };
}
