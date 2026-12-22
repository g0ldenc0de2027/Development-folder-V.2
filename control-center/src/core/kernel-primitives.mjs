import crypto from 'node:crypto';

/**
 * Pure zero-IO L1a kernel primitives (Zero-Audit-Debt v2.1).
 * Strictly pure: NO filesystem, NO child_process, NO network, NO Date.now(), NO Math.random(), NO global process.
 * Only deterministic computation and `node:crypto` hashing are permitted.
 */

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeForCanonicalJson(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('CANONICAL_JSON_NON_FINITE_NUMBER');
    return Object.is(value, -0) ? 0 : value;
  }
  if (t === 'string') {
    if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) {
      throw new TypeError('CANONICAL_JSON_LONE_SURROGATE');
    }
    return value;
  }
  if (t === 'boolean') return value;
  if (t !== 'object') throw new TypeError(`CANONICAL_JSON_UNSUPPORTED_TYPE:${t}`);

  if (seen.has(value)) throw new TypeError('CANONICAL_JSON_CYCLE');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => normalizeForCanonicalJson(item, seen));
    }
    const out = Object.create(null);
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        throw new TypeError(`CANONICAL_JSON_FORBIDDEN_KEY:${key}`);
      }
      if (typeof key.isWellFormed === 'function' && !key.isWellFormed()) {
        throw new TypeError('CANONICAL_JSON_LONE_SURROGATE_KEY');
      }
      const propVal = value[key];
      if (propVal !== undefined) {
        out[key] = normalizeForCanonicalJson(propVal, seen);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function canonicalJsonStringify(value) {
  return JSON.stringify(normalizeForCanonicalJson(value));
}

export function canonicalJsonHash(value) {
  return crypto.createHash('sha256').update(canonicalJsonStringify(value), 'utf8').digest('hex');
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r\n]/;

export function escapeCsvCell(value, { delimiter = ';', formulaGuard = true } = {}) {
  let str = value == null ? '' : String(value);
  if (formulaGuard && CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  const needsQuote = str.includes('"') || str.includes('\n') || str.includes('\r') || str.includes(delimiter);
  if (!needsQuote) return str;
  return `"${str.replace(/"/g, '""')}"`;
}

export function formatCsvWithBom(rows, { delimiter = ';', formulaGuard = true, bom = true } = {}) {
  const lines = rows.map((row) => row.map((cell) => escapeCsvCell(cell, { delimiter, formulaGuard })).join(delimiter));
  return `${bom ? '\uFEFF' : ''}${lines.join('\r\n')}\r\n`;
}

export function createSafeClock({ nowWallMs, nowMonoMs, maxStallDriftMs = 5000 } = {}) {
  if (typeof nowWallMs !== 'function' || typeof nowMonoMs !== 'function') {
    throw new TypeError('SAFE_CLOCK_REQUIRES_INJECTED_CLOCKS');
  }
  if (!Number.isFinite(maxStallDriftMs) || maxStallDriftMs < 0) {
    throw new TypeError('SAFE_CLOCK_INVALID_DRIFT_LIMIT');
  }
  let lastWall = null;
  let lastMono = null;

  const sample = () => {
    const wall = nowWallMs();
    const mono = nowMonoMs();
    if (!Number.isFinite(wall) || !Number.isFinite(mono)) {
      throw new RangeError('SAFE_CLOCK_NON_FINITE_READING');
    }
    if (lastWall !== null && lastMono !== null) {
      const wallDelta = wall - lastWall;
      const monoDelta = mono - lastMono;
      if (wallDelta > maxStallDriftMs && monoDelta <= 0) {
        throw new Error('CLOCK_MONOTONIC_STALL');
      }
      // Advance baseline ONLY when monotonic clock actually progresses; otherwise
      // frequent polling would keep resetting the baseline and hide a frozen QPC.
      if (mono > lastMono) {
        lastWall = wall;
        lastMono = mono;
      }
    } else {
      lastWall = wall;
      lastMono = mono;
    }
    return { wall, mono };
  };

  return {
    nowWallMs: () => sample().wall,
    nowMonoMs: () => sample().mono,
    elapsedSince: (startMonoMs) => {
      if (!Number.isFinite(startMonoMs)) throw new TypeError('SAFE_CLOCK_INVALID_START');
      const cur = sample().mono;
      return Math.max(0, cur - startMonoMs);
    },
    isDeadlineExpired: (deadlineWallMs) => {
      if (!Number.isFinite(deadlineWallMs)) throw new TypeError('SAFE_CLOCK_INVALID_DEADLINE');
      return sample().wall >= deadlineWallMs;
    },
  };
}

const RESERVED_WINDOWS_BASE_RE = /^(?:con|nul|aux|prn|conin\$|conout\$|clock\$|(?:com|lpt)(?:[1-9]|[¹²³]))$/i;

export function validateSafePathInput(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    return { ok: false, code: 'PATH_EMPTY' };
  }
  if (rawPath.includes('\0')) {
    return { ok: false, code: 'PATH_NULL_BYTE' };
  }
  if (typeof rawPath.isWellFormed === 'function' && !rawPath.isWellFormed()) {
    return { ok: false, code: 'PATH_LONE_SURROGATE' };
  }
  if (/^\\\\\?\\/i.test(rawPath)) {
    return { ok: false, code: 'PATH_EXTENDED_PREFIX_REJECTED' };
  }
  if (/^\\\\\.\\/i.test(rawPath) || /^\\(?:Device|\?\?)\\/i.test(rawPath) || /GLOBALROOT/i.test(rawPath)) {
    return { ok: false, code: 'PATH_DEVICE_NAMESPACE_REJECTED' };
  }
  if (/^\\\\/.test(rawPath) || /^\/\//.test(rawPath) || /^\\\\@/.test(rawPath)) {
    return { ok: false, code: 'PATH_UNC_REJECTED' };
  }
  // Drive-relative path like C:foo (missing slash after colon)
  if (/^[A-Za-z]:(?![\\/])/.test(rawPath)) {
    return { ok: false, code: 'PATH_DRIVE_RELATIVE_REJECTED' };
  }

  const withoutDrive = /^[A-Za-z]:[\\/]/.test(rawPath) ? rawPath.slice(3) : rawPath;
  if (withoutDrive.includes(':')) {
    return { ok: false, code: 'PATH_ADS_OR_COLON_REJECTED' };
  }

  const normalizedSlashes = withoutDrive.replace(/\\/g, '/');
  const segments = normalizedSlashes.split('/');
  for (const seg of segments) {
    if (seg === '') continue;
    if (seg === '.' || seg === '..') {
      return { ok: false, code: 'PATH_TRAVERSAL_SEGMENT' };
    }
    if (/[. ]$/.test(seg)) {
      return { ok: false, code: 'PATH_TRAILING_DOT_OR_SPACE' };
    }
    const baseName = seg.split('.')[0].trim();
    if (RESERVED_WINDOWS_BASE_RE.test(baseName)) {
      return { ok: false, code: 'PATH_WINDOWS_RESERVED_NAME' };
    }
  }
  return { ok: true, normalized: rawPath.normalize('NFC') };
}

export function isSubpathSafe(rootPath, candidatePath) {
  const rCheck = validateSafePathInput(rootPath);
  if (!rCheck.ok) return false;
  const cCheck = validateSafePathInput(candidatePath);
  if (!cCheck.ok) return false;
  const normRoot = rootPath.normalize('NFC').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const normCand = candidatePath.normalize('NFC').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return normCand === normRoot || normCand.startsWith(`${normRoot}/`);
}

const FORBIDDEN_ENV_KEYS = new Set([
  'node_options',
  'node_path',
  'node_extra_ca_certs',
  'node_tls_reject_unauthorized',
  'node_use_env_proxy',
  'electron_run_as_node',
]);

export function validateEnvAllowlist(envObj, allowedKeys = []) {
  const allowedLower = new Set(allowedKeys.map((k) => String(k).toLowerCase()));
  const out = Object.create(null);
  const dropped = [];
  for (const [k, v] of Object.entries(envObj || {})) {
    const lk = k.toLowerCase();
    if (FORBIDDEN_ENV_KEYS.has(lk) || !allowedLower.has(lk)) {
      dropped.push(k);
      continue;
    }
    out[k] = v == null ? '' : String(v);
  }
  return { env: out, dropped };
}

const CMD_META_RE = /[&|<>^%!]/;

export function validateCmdArgv(argv, { isCmdShim = false } = {}) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new TypeError('SAFE_EXEC_EMPTY_ARGV');
  }
  for (const arg of argv) {
    if (typeof arg !== 'string') throw new TypeError('SAFE_EXEC_NON_STRING_ARG');
    if (arg.includes('\0')) throw new TypeError('SAFE_EXEC_NULL_BYTE_ARG');
    if (isCmdShim && CMD_META_RE.test(arg)) {
      throw new Error(`SAFE_EXEC_CMD_METACHAR_REJECTED:${arg}`);
    }
  }
  return argv.slice();
}

function parseIpv4Part(part) {
  if (/^0x[0-9a-f]+$/i.test(part)) return Number.parseInt(part, 16);
  if (/^0[0-7]+$/.test(part)) return Number.parseInt(part, 8);
  if (/^\d+$/.test(part)) return Number.parseInt(part, 10);
  return Number.NaN;
}

function parseIpv4Flexible(host) {
  const h = host.trim();
  if (!h) return null;
  const parts = h.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const nums = [];
  for (const p of parts) {
    if (!p) return null;
    const val = parseIpv4Part(p);
    if (!Number.isInteger(val) || val < 0) return null;
    nums.push(val);
  }
  // Support abbreviated POSIX/inet_aton/WHATWG forms: a, a.b, a.b.c, a.b.c.d
  let addr;
  if (nums.length === 1) {
    if (nums[0] > 0xffffffff) return null;
    addr = nums[0];
  } else if (nums.length === 2) {
    if (nums[0] > 255 || nums[1] > 0xffffff) return null;
    addr = ((nums[0] << 24) >>> 0) + nums[1];
  } else if (nums.length === 3) {
    if (nums[0] > 255 || nums[1] > 255 || nums[2] > 0xffff) return null;
    addr = ((nums[0] << 24) >>> 0) + (nums[1] << 16) + nums[2];
  } else {
    if (nums.some((n) => n > 255)) return null;
    addr = ((nums[0] << 24) >>> 0) + (nums[1] << 16) + (nums[2] << 8) + nums[3];
  }
  return [(addr >>> 24) & 255, (addr >>> 16) & 255, (addr >>> 8) & 255, addr & 255];
}

function isBlockedIpv4(octets) {
  const [a, b] = octets;
  if (a === 0 || a === 127) return true; // 0.0.0.0/8, loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.169.254
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

export function isBlockedSsrfHostOrIp(hostOrIp) {
  if (typeof hostOrIp !== 'string' || !hostOrIp.trim()) return true;
  let h = hostOrIp.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);

  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.endsWith('.nip.io') || h.endsWith('.sslip.io') || h.endsWith('.xip.io')) return true;

  // IPv6 checks
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true;
    const mapped = h.match(/^::ffff:(.+)$/);
    if (mapped) {
      const v4 = parseIpv4Flexible(mapped[1]);
      return v4 ? isBlockedIpv4(v4) : true;
    }
    if (/^(?:fc|fd)[0-9a-f]{0,2}:/.test(h)) return true; // ULA + fd00:ec2::254
    if (/^fe[89ab][0-9a-f]?:/.test(h)) return true; // fe80::/10 link-local
    return false;
  }

  const v4 = parseIpv4Flexible(h);
  if (v4) return isBlockedIpv4(v4);
  return false;
}
