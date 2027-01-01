export const PRIVATE_CATALOG_PREFIXES = Object.freeze([
  'auth/',
  'subscription/',
  'admin/',
  'runyour/',
]);

const DEFAULT_SENSITIVE_TLDS = Object.freeze(['.gov', '.mil', '.int']);

// Pure zero-dependency SHA-256 (FIPS 180-4) so catalog-roe-policy.mjs stays browser-safe for esbuild & Pure L1a.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Utf8(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667; let h1 = 0xbb67ae85; let h2 = 0x3c6ef372; let h3 = 0xa54ff53a;
  let h4 = 0x510e527f; let h5 = 0x9b05688c; let h6 = 0x1f83d9ab; let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3;
    let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, '0')).join('');
}

/**
 * Validates an offline declarative model catalog against forbidden private endpoint prefixes
 * and optional pinned `upstream.lock.json` SHA-256 digest (IMP-0244).
 */
export function validateOfflineModelCatalog({
  catalog,
  lockEntry = null,
  rawCatalogText = '',
} = {}) {
  const violations = [];
  const models = Array.isArray(catalog?.models) ? catalog.models : (Array.isArray(catalog) ? catalog : null);
  if (!models) {
    return { ok: false, code: 'CATALOG_INVALID', violations: [{ code: 'CATALOG_MODELS_MISSING' }] };
  }
  for (const m of models) {
    const id = String(m?.id || m?.modelId || '').trim();
    const ep = String(m?.endpoint || m?.path || '').trim().replace(/^\/+/, '');
    const loweredId = id.toLowerCase();
    const loweredEp = ep.toLowerCase();
    for (const prefix of PRIVATE_CATALOG_PREFIXES) {
      if (loweredId.startsWith(prefix) || loweredEp.startsWith(prefix)) {
        violations.push({ code: 'PRIVATE_CATALOG_PREFIX_FORBIDDEN', modelId: id, prefix });
      }
    }
  }
  let shaVerified = false;
  if (lockEntry && typeof lockEntry === 'object') {
    const expectedSha = String(lockEntry.sha256 || '').trim().toLowerCase();
    const commit = String(lockEntry.upstreamCommit || '').trim();
    if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
      violations.push({ code: 'UPSTREAM_LOCK_SHA256_INVALID' });
    } else if (!rawCatalogText || sha256Utf8(rawCatalogText) !== expectedSha) {
      violations.push({ code: 'UPSTREAM_LOCK_SHA256_MISMATCH', expectedSha });
    } else if (!/^[0-9a-f]{7,64}$/i.test(commit)) {
      violations.push({ code: 'UPSTREAM_LOCK_COMMIT_INVALID' });
    } else {
      let parsedMatches = false;
      try {
        const parsedRaw = JSON.parse(rawCatalogText);
        parsedMatches = JSON.stringify(parsedRaw) === JSON.stringify(catalog);
      } catch {
        parsedMatches = false;
      }
      if (!parsedMatches) {
        violations.push({ code: 'CATALOG_RAW_TEXT_MISMATCH' });
      } else {
        shaVerified = true;
      }
    }
  }
  return {
    ok: violations.length === 0,
    code: violations.length === 0 ? 'OK' : violations[0].code,
    modelCount: models.length,
    shaVerified,
    violations,
  };
}

/**
 * Review-only upstream catalog diff using `relTol = 1e-12` for numeric pricing fields (IMP-0244).
 */
export function diffUpstreamModelCatalog(localModels = [], upstreamModels = [], {
  relTol = 1e-12,
  upstreamCommit = '',
  upstreamSha256 = '',
} = {}) {
  const localMap = new Map((Array.isArray(localModels) ? localModels : []).map((m) => [String(m?.id || ''), m]));
  const upMap = new Map((Array.isArray(upstreamModels) ? upstreamModels : []).map((m) => [String(m?.id || ''), m]));
  const changes = [];
  const tol = Number.isFinite(Number(relTol)) && Number(relTol) > 0 ? Number(relTol) : 1e-12;

  for (const [id, um] of upMap.entries()) {
    if (!id) continue;
    const lm = localMap.get(id);
    if (!lm) {
      changes.push({ kind: 'ADDED', modelId: id });
      continue;
    }
    const numericKeys = new Set([
      ...Object.keys(lm).filter((k) => typeof lm[k] === 'number'),
      ...Object.keys(um).filter((k) => typeof um[k] === 'number'),
    ]);
    for (const k of numericKeys) {
      const a = lm[k];
      const b = um[k];
      if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) {
        if (a !== b) changes.push({ kind: 'CHANGED', modelId: id, field: k, local: a, upstream: b });
        continue;
      }
      if (a === 0 && b === 0) continue;
      const denom = Math.max(Math.abs(a), Math.abs(b));
      if (Math.abs(a - b) / denom > tol) {
        changes.push({ kind: 'CHANGED', modelId: id, field: k, local: a, upstream: b });
      }
    }
  }
  for (const id of localMap.keys()) {
    if (id && !upMap.has(id)) changes.push({ kind: 'REMOVED', modelId: id });
  }
  return {
    reviewOnly: true,
    hasDrift: changes.length > 0,
    changes,
    provenance: {
      upstreamCommit: String(upstreamCommit || ''),
      upstreamSha256: String(upstreamSha256 || ''),
      relTol: tol,
    },
  };
}

/**
 * Fail-closed CSV allowlist parser (IMP-0244):
 * - Empty/whitespace/comma-only `","` yields `{ entries: [], wildcard: false }` (never matches all!)
 * - `'*'` is accepted ONLY when `allowWildcard === true` as an explicit reserved sentinel.
 */
export function parseAllowlistCsvFailClosed(raw, { allowWildcard = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, entries: [], wildcard: false };
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return { ok: true, entries: [], wildcard: false };
  if (parts.includes('*')) {
    if (allowWildcard !== true) {
      return { ok: false, code: 'WILDCARD_NOT_ALLOWED', entries: [], wildcard: false };
    }
    return { ok: true, entries: [], wildcard: true };
  }
  return { ok: true, entries: [...new Set(parts.map((p) => p.toLowerCase()))], wildcard: false };
}

/**
 * Deny-first RoE evaluator fixing donor gaps (IMP-0244):
 * - Blackout overrides allowlist
 * - Strips trailing DNS dots before sensitive-TLD check (donor roe.py:514-531)
 * - Fails loudly on invalid forbidden regex instead of silent skip (donor roe.py:632-641)
 */
export function evaluateRoePolicy({
  targetHost = '',
  targetPath = '',
  forbiddenPatterns = [],
  allowlist = [],
  blackouts = [],
  sensitiveTlds = DEFAULT_SENSITIVE_TLDS,
  nowUtc = '',
} = {}) {
  const host = String(targetHost || '').trim().replace(/\.+$/, '').toLowerCase();
  const pathStr = String(targetPath || '').trim();
  if (!host) return { allowed: false, code: 'EMPTY_TARGET_HOST' };

  // 1. Deny-first blackout check (never skip when blackouts are configured and nowUtc is omitted!)
  if (Array.isArray(blackouts) && blackouts.length > 0) {
    if (!nowUtc) return { allowed: false, code: 'INVALID_NOW_UTC' };
    const nowMs = Date.parse(nowUtc);
    if (!Number.isFinite(nowMs)) return { allowed: false, code: 'INVALID_NOW_UTC' };
    for (const b of blackouts) {
      const bs = Date.parse(String(b?.startUtc || ''));
      const be = Date.parse(String(b?.endUtc || ''));
      if (!Number.isFinite(bs) || !Number.isFinite(be) || bs >= be) {
        return { allowed: false, code: 'INVALID_BLACKOUT_INTERVAL' };
      }
      if (nowMs >= bs && nowMs < be) {
        return { allowed: false, code: 'DENY_BLACKOUT_WINDOW' };
      }
    }
  }

  // 2. Sensitive TLD check on trailing-dot-stripped host
  for (const tld of Array.isArray(sensitiveTlds) ? sensitiveTlds : DEFAULT_SENSITIVE_TLDS) {
    const normTld = String(tld || '').trim().toLowerCase();
    if (normTld && (host === normTld.slice(1) || host.endsWith(normTld))) {
      return { allowed: false, code: 'DENY_SENSITIVE_TLD', tld: normTld };
    }
  }

  // 3. Strict forbidden regex compilation (never silently skip invalid regex!)
  const subject = `${host}${pathStr}`;
  for (const pat of Array.isArray(forbiddenPatterns) ? forbiddenPatterns : []) {
    let re;
    try {
      re = pat instanceof RegExp
        ? new RegExp(pat.source, pat.flags.replace(/[gy]/g, ''))
        : new RegExp(String(pat), 'i');
    } catch {
      return { allowed: false, code: 'INVALID_FORBIDDEN_REGEX', pattern: String(pat) };
    }
    if (re.test(subject)) {
      return { allowed: false, code: 'DENY_FORBIDDEN_PATTERN', pattern: String(pat) };
    }
  }

  // 4. Fail-closed allowlist check (empty allowlist denies everything)
  const parsedAllow = Array.isArray(allowlist)
    ? { ok: true, entries: allowlist.map((e) => String(e || '').trim().replace(/\.+$/, '').toLowerCase()).filter(Boolean), wildcard: false }
    : parseAllowlistCsvFailClosed(allowlist);
  if (!parsedAllow.ok) return { allowed: false, code: parsedAllow.code };
  if (parsedAllow.entries.length === 0) {
    return { allowed: false, code: 'DENY_EMPTY_ALLOWLIST' };
  }
  const matched = parsedAllow.entries.some((entry) => host === entry || host.endsWith(`.${entry}`));
  if (!matched) {
    return { allowed: false, code: 'DENY_NOT_ALLOWLISTED', host };
  }
  return { allowed: true, code: 'ALLOW', host };
}

/**
 * Enforces bundle allowlist on BOTH `PluginBundle` and standalone non-`PluginBundle` items (IMP-0244).
 */
export function evaluatePluginBundleAllowlist(items = [], allowlistCsv = '') {
  const parsed = parseAllowlistCsvFailClosed(allowlistCsv, { allowWildcard: false });
  if (!parsed.ok) {
    return { ok: false, code: parsed.code, allowed: [], blocked: Array.isArray(items) ? items : [] };
  }
  const allowSet = new Set(parsed.entries);
  const allowed = [];
  const blocked = [];
  for (const item of Array.isArray(items) ? items : []) {
    const bundleKey = String(item?.bundleId || item?.id || item?.name || '').trim().toLowerCase();
    if (bundleKey && allowSet.has(bundleKey)) {
      allowed.push(item);
    } else {
      blocked.push({ item, reason: 'PLUGIN_BUNDLE_NOT_ALLOWLISTED' });
    }
  }
  return {
    ok: blocked.length === 0,
    code: blocked.length === 0 ? 'OK' : 'PLUGIN_BUNDLE_NOT_ALLOWLISTED',
    allowed,
    blocked,
  };
}
