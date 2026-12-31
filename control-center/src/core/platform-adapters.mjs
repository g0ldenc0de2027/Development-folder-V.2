import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { hardenNtfsDaclSync } from './win-safe-io.mjs';
import { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from './redaction.mjs';
import { validateCmdArgv, validateEnvAllowlist } from './kernel-primitives.mjs';

/**
 * Zero-Audit-Debt v2.1 (Wave 5 / T-501): L1b Platform & IO Adapters.
 * Zero new npm dependencies — uses built-in Node 24 APIs (`node:sqlite`, `node:fs`,
 * `node:child_process`, `node:dns/promises`, `fetch`).
 *
 * Components:
 *  1. SafePathIo: resolveContainedPath + writeNewFileExclusive (Windows-hardened).
 *  2. safeExec: argv-only subprocess execution, case-insensitive env allowlist,
 *     byte-accurate maxBufferBytes, tree-kill on timeout/overflow, resolves on exit+grace.
 *  3. safeFetch: manual redirects + DNS-pinned SSRF guard, decoded stream byte cap,
 *     capped Retry-After & idempotency-key-gated retries.
 *  4. SqliteIdempotencyStore: WAL-enforced STRICT tables, schema_version handshake,
 *     2-phase BEGIN IMMEDIATE claim/commit/replay with fencing token & secret redaction.
 */

const RESERVED_WINDOWS_BASE_RE = /^(?:con|nul|aux|prn|conin\$|conout\$|clock\$|(?:com|lpt)(?:[1-9]|[¹²³]))$/i;
// ============================================================================
// 1. SafePathIo (Windows & POSIX path containment)
// ============================================================================

function validateRawPathInput(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new Error('SAFE_PATH_EMPTY');
  }
  if (rawPath.includes('\0')) throw new Error('SAFE_PATH_NULL_BYTE');
  if (/[\u0000-\u001f\u007f]/.test(rawPath)) throw new Error('SAFE_PATH_CONTROL_CHAR');
  if (typeof rawPath.isWellFormed === 'function' && !rawPath.isWellFormed()) {
    throw new Error('SAFE_PATH_LONE_SURROGATE');
  }
  if (/^\\\\\?\\/i.test(rawPath)) throw new Error('SAFE_PATH_EXTENDED_PREFIX_REJECTED');
  if (/^\\\\\.\\/i.test(rawPath) || /^\\(?:Device|\?\?)\\/i.test(rawPath) || /GLOBALROOT/i.test(rawPath)) {
    throw new Error('SAFE_PATH_DEVICE_NAMESPACE_REJECTED');
  }
  if (/^\\\\/.test(rawPath) || /^\/\//.test(rawPath) || /^\\\\@/.test(rawPath)) {
    throw new Error('SAFE_PATH_UNC_REJECTED');
  }
  if (/^[A-Za-z]:(?![\\/])/.test(rawPath)) {
    throw new Error('SAFE_PATH_DRIVE_RELATIVE_REJECTED');
  }
  const withoutDrive = /^[A-Za-z]:[\\/]/.test(rawPath) ? rawPath.slice(3) : rawPath;
  if (withoutDrive.includes(':')) {
    throw new Error('SAFE_PATH_ADS_OR_COLON_REJECTED');
  }
  const segments = withoutDrive.replace(/\\/g, '/').split('/');
  for (const seg of segments) {
    if (seg === '') continue;
    if (seg === '.' || seg === '..') throw new Error('SAFE_PATH_TRAVERSAL_SEGMENT');
    if (/[. ]$/.test(seg)) throw new Error('SAFE_PATH_TRAILING_DOT_OR_SPACE');
    const baseName = seg.split('.')[0].trim();
    if (RESERVED_WINDOWS_BASE_RE.test(baseName)) {
      throw new Error(`SAFE_PATH_RESERVED_NAME:${baseName}`);
    }
  }
}

function toInternalWinLongPath(absPath) {
  if (process.platform !== 'win32') return absPath;
  if (absPath.startsWith('\\\\?\\')) return absPath;
  if (absPath.length > 240 && /^[A-Za-z]:\\/.test(absPath)) {
    return `\\\\?\\${absPath}`;
  }
  return absPath;
}

function normalizeForCompare(p) {
  const clean = p.replace(/^\\\\\?\\/, '').normalize('NFC').replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}

function isContained(canonRoot, candidate) {
  const r = normalizeForCompare(canonRoot);
  const c = normalizeForCompare(candidate);
  return c === r || c.startsWith(`${r}/`);
}

function realpathNative(p) {
  return fs.realpathSync.native(toInternalWinLongPath(p));
}

function findNearestExistingAncestor(absTarget) {
  let current = absTarget;
  const missingSuffix = [];
  while (true) {
    try {
      fs.lstatSync(toInternalWinLongPath(current));
      return { ancestor: current, missingSuffix: missingSuffix.reverse() };
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
      const parent = path.dirname(current);
      if (parent === current) throw err;
      missingSuffix.push(path.basename(current));
      current = parent;
    }
  }
}

function assertNoReparsePointsUnder(canonRoot, targetAbs) {
  const rel = path.relative(canonRoot, targetAbs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
  let cursor = canonRoot;
  for (const part of rel.split(path.sep)) {
    if (!part) continue;
    cursor = path.join(cursor, part);
    try {
      const st = fs.lstatSync(toInternalWinLongPath(cursor));
      if (st.isSymbolicLink()) {
        throw new Error(`SAFE_PATH_SYMLINK_FORBIDDEN:${cursor}`);
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') return;
      throw err;
    }
  }
}

export function resolveContainedPath(rootDir, relativeInput, { allowMissing = true } = {}) {
  if (typeof rootDir !== 'string' || !rootDir.trim()) {
    throw new Error('SAFE_PATH_ROOT_EMPTY');
  }
  validateRawPathInput(relativeInput);
  if (path.isAbsolute(relativeInput) || /^[A-Za-z]:[\\/]/.test(relativeInput)) {
    throw new Error('SAFE_PATH_ABSOLUTE_NOT_ALLOWED');
  }

  const canonRoot = realpathNative(path.resolve(rootDir));
  const candidateAbs = path.resolve(canonRoot, relativeInput.normalize('NFC'));
  if (!isContained(canonRoot, candidateAbs)) {
    throw new Error('SAFE_PATH_ESCAPES_ROOT');
  }

  const { ancestor, missingSuffix } = findNearestExistingAncestor(candidateAbs);
  if (!allowMissing && missingSuffix.length > 0) {
    throw new Error('SAFE_PATH_NOT_FOUND');
  }
  const canonAncestor = realpathNative(ancestor);
  if (!isContained(canonRoot, canonAncestor)) {
    throw new Error('SAFE_PATH_SYMLINK_ESCAPES_ROOT');
  }
  assertNoReparsePointsUnder(canonRoot, ancestor);

  // Re-validate suffix segments strictly against traversal and reserved names
  for (const seg of missingSuffix) {
    validateRawPathInput(seg);
  }
  const resolved = missingSuffix.length > 0 ? path.join(canonAncestor, ...missingSuffix) : canonAncestor;
  if (!isContained(canonRoot, resolved)) {
    throw new Error('SAFE_PATH_ESCAPES_ROOT');
  }
  return { canonRoot, resolvedPath: resolved };
}

export function writeNewFileExclusive(rootDir, relativeInput, content, { encoding = 'utf8', ensureDirs = true } = {}) {
  const { canonRoot, resolvedPath } = resolveContainedPath(rootDir, relativeInput, { allowMissing: true });
  const parentDir = path.dirname(resolvedPath);
  if (ensureDirs) {
    fs.mkdirSync(toInternalWinLongPath(parentDir), { recursive: true });
    // Re-check containment & reparse points after directory creation
    const canonParent = realpathNative(parentDir);
    if (!isContained(canonRoot, canonParent)) {
      throw new Error('SAFE_PATH_ESCAPES_ROOT_AFTER_MKDIR');
    }
    assertNoReparsePointsUnder(canonRoot, canonParent);
  }

  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), encoding);
  // Pre-open reparse verification + note: on Windows user-space Node, parent directory
  // swaps between lstat and open remain a documented OS residual risk (no openat/O_DIRECTORY).
  assertNoReparsePointsUnder(canonRoot, parentDir);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
    | (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);
  const fd = fs.openSync(toInternalWinLongPath(resolvedPath), flags, 0o600);
  let writtenResult = null;
  try {
    const fdStat = fs.fstatSync(fd);
    const pathStat = fs.lstatSync(toInternalWinLongPath(resolvedPath));
    if (pathStat.isSymbolicLink() || fdStat.ino !== pathStat.ino || fdStat.dev !== pathStat.dev) {
      throw new Error('SAFE_PATH_TOCTOU_MISMATCH');
    }
    const preWriteReal = realpathNative(resolvedPath);
    if (!isContained(canonRoot, preWriteReal)) {
      throw new Error('SAFE_PATH_ESCAPES_ROOT_BEFORE_WRITE');
    }
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    fs.fsyncSync(fd);
    writtenResult = { path: preWriteReal, bytesWritten: buf.length, dev: fdStat.dev, ino: fdStat.ino };
  } finally {
    fs.closeSync(fd);
  }
  hardenNtfsDaclSync(writtenResult.path);
  return writtenResult;
}

// ============================================================================
// 2. safeExec (Hardened subprocess runner)
// ============================================================================

export function buildFilteredEnv(sourceEnv, allowedKeys = []) {
  const definedOnly = Object.create(null);
  for (const [k, v] of Object.entries(sourceEnv || {})) {
    if (v !== undefined) definedOnly[k] = v;
  }
  return validateEnvAllowlist(definedOnly, allowedKeys).env;
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
      const taskkillExe = path.join(sysRoot, 'System32', 'taskkill.exe');
      const bin = fs.existsSync(taskkillExe) ? taskkillExe : 'taskkill';
      const res = spawnSync(bin, ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5000,
        windowsHide: true,
      });
      if (res.error || res.status !== 0) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    } catch {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
  }
}

export async function safeExec(binPath, argv, options = {}) {
  if (typeof binPath !== 'string' || !path.isAbsolute(binPath)) {
    throw new TypeError('SAFE_EXEC_BIN_MUST_BE_ABSOLUTE');
  }
  if (!Array.isArray(argv)) {
    throw new TypeError('SAFE_EXEC_ARGV_MUST_BE_ARRAY');
  }
  const baseBin = path.basename(binPath);
  const isCmdShim = /\.(?:cmd|bat)$/i.test(binPath) || /^cmd(?:\.exe)?$/i.test(baseBin);
  const cleanArgs = argv.length === 0 ? [] : validateCmdArgv(argv, { isCmdShim }).map((arg) => {
    if (isCmdShim && /[\r\n]/.test(arg)) {
      throw new Error('SAFE_EXEC_CMD_NEWLINE_REJECTED');
    }
    return arg;
  });

  if (!fs.existsSync(binPath)) {
    throw new Error(`SAFE_EXEC_BIN_NOT_FOUND:${binPath}`);
  }

  const {
    cwd = path.dirname(binPath),
    env = process.env,
    allowedEnvKeys = process.platform === 'win32'
      ? ['SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'PATHEXT']
      : ['PATH', 'LANG', 'LC_ALL', 'TMPDIR'],
    input = null,
    timeoutMs = 15_000,
    maxBufferBytes = 1024 * 1024,
    exitGraceMs = 250,
    encoding = 'utf8',
  } = options;

  const filteredEnv = buildFilteredEnv(env, allowedEnvKeys);

  return new Promise((resolve, reject) => {
    let settled = false;
    let exited = false;
    let killedReason = null;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks = [];
    const stderrChunks = [];
    let timeoutTimer = null;
    let graceTimer = null;

    const child = spawn(binPath, cleanArgs, {
      cwd,
      env: filteredEnv,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    const finalize = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      // Destroy lingering pipes if a detached grandchild holds them open
      try { child.stdout?.destroy(); } catch { /* ignore */ }
      try { child.stderr?.destroy(); } catch { /* ignore */ }
      try { child.stdin?.destroy(); } catch { /* ignore */ }

      const stdout = Buffer.concat(stdoutChunks).toString(encoding);
      const stderr = Buffer.concat(stderrChunks).toString(encoding);
      if (killedReason) {
        const err = new Error(killedReason);
        err.code = killedReason;
        err.stdout = stdout;
        err.stderr = stderr;
        err.stdoutBytes = stdoutBytes;
        err.stderrBytes = stderrBytes;
        reject(err);
        return;
      }
      resolve({ exitCode, signal, stdout, stderr, stdoutBytes, stderrBytes });
    };

    const triggerKill = (reason) => {
      if (killedReason || settled) return;
      killedReason = reason;
      killProcessTree(child);
      if (!graceTimer) {
        graceTimer = setTimeout(() => finalize(null, 'SIGKILL'), exitGraceMs);
        graceTimer.unref?.();
      }
    };

    timeoutTimer = setTimeout(() => triggerKill('SAFE_EXEC_TIMEOUT'), timeoutMs);
    timeoutTimer.unref?.();

    child.stdout.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.length;
      if (stdoutBytes > maxBufferBytes) {
        triggerKill('SAFE_EXEC_MAX_BUFFER_EXCEEDED');
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrBytes += buf.length;
      if (stderrBytes > maxBufferBytes) {
        triggerKill('SAFE_EXEC_MAX_BUFFER_EXCEEDED');
        return;
      }
      stderrChunks.push(buf);
    });

    child.stdin.on('error', (err) => {
      if (err && err.code === 'EPIPE') return;
    });
    if (input !== null && input !== undefined) {
      child.stdin.end(Buffer.isBuffer(input) ? input : Buffer.from(String(input), encoding));
    } else {
      child.stdin.end();
    }

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      reject(err);
    });

    // Resolve on `exit` + grace window instead of hanging on `close`
    // when a detached grandchild inherits stdout/stderr handles.
    child.on('exit', (code, signal) => {
      exited = true;
      if (settled) return;
      graceTimer = setTimeout(() => finalize(code, signal), exitGraceMs);
      graceTimer.unref?.();
    });

    child.on('close', (code, signal) => {
      if (exited || killedReason) finalize(code, signal);
    });
  });
}

// ============================================================================
// 3. safeFetch (SSRF-hardened HTTP client)
// ============================================================================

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
  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

function parseIpv6ToBigInt(raw) {
  const h = raw.split('%')[0].toLowerCase();
  if (!h.includes(':')) return null;
  let working = h;
  const lastColon = working.lastIndexOf(':');
  const tail = working.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4Flexible(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = working.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 && missing < 0) return null;
  const groups = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;
  let val = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    val = (val << 16n) | BigInt(Number.parseInt(g, 16));
  }
  return val;
}

function isIpv6InCidr(addr, base, prefixLen) {
  const shift = BigInt(128 - prefixLen);
  return (addr >> shift) === (base >> shift);
}

function isBlockedIpv6BigInt(addr) {
  if (addr === 0n || addr === 1n) return true; // :: and ::1
  // ::/96 (IPv4-compatible IPv6, RFC 4291 deprecated)
  if (isIpv6InCidr(addr, 0n, 96)) {
    const v4 = Number(addr & 0xffffffffn);
    return isBlockedIpv4([(v4 >>> 24) & 255, (v4 >>> 16) & 255, (v4 >>> 8) & 255, v4 & 255]);
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (isIpv6InCidr(addr, 0xffff00000000n, 96)) {
    const v4 = Number(addr & 0xffffffffn);
    return isBlockedIpv4([(v4 >>> 24) & 255, (v4 >>> 16) & 255, (v4 >>> 8) & 255, v4 & 255]);
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (isIpv6InCidr(addr, 0x0064ff9b000000000000000000000000n, 96)) {
    return true;
  }
  // 64:ff9b:1::/48 (NAT64 local-use)
  if (isIpv6InCidr(addr, 0x0064ff9b000100000000000000000000n, 48)) {
    return true;
  }
  // 2002::/16 (6to4 tunneling)
  if (isIpv6InCidr(addr, 0x20020000000000000000000000000000n, 16)) {
    return true;
  }
  // 2001::/32 (Teredo tunneling)
  if (isIpv6InCidr(addr, 0x20010000000000000000000000000000n, 32)) {
    return true;
  }
  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast), 100::/64 (discard), 2001:db8::/32 (doc)
  if (isIpv6InCidr(addr, 0xfc000000000000000000000000000000n, 7)) return true;
  if (isIpv6InCidr(addr, 0xfe800000000000000000000000000000n, 10)) return true;
  if (isIpv6InCidr(addr, 0xfec00000000000000000000000000000n, 10)) return true;
  if (isIpv6InCidr(addr, 0xff000000000000000000000000000000n, 8)) return true;
  if (isIpv6InCidr(addr, 0x01000000000000000000000000000000n, 64)) return true;
  if (isIpv6InCidr(addr, 0x20010db8000000000000000000000000n, 32)) return true;
  return false;
}

export function isBlockedSsrfAddress(hostOrIp) {
  if (typeof hostOrIp !== 'string' || !hostOrIp.trim()) return true;
  let h = hostOrIp.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.endsWith('.nip.io') || h.endsWith('.sslip.io') || h.endsWith('.xip.io')) return true;
  if (h.includes(':')) {
    const v6 = parseIpv6ToBigInt(h);
    return v6 === null ? true : isBlockedIpv6BigInt(v6);
  }
  const v4 = parseIpv4Flexible(h);
  return v4 ? isBlockedIpv4(v4) : false;
}

async function assertSafeOutboundUrl(urlObj, { allowLoopbackForTest = false, allowedHosts = null, deadlineMs = null, dnsLookupFn = dns.lookup } = {}) {
  if (!['http:', 'https:'].includes(urlObj.protocol)) {
    throw new Error(`SAFE_HTTP_PROTOCOL_BLOCKED:${urlObj.protocol}`);
  }
  const host = urlObj.hostname.toLowerCase();
  if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
    const allowedSet = new Set(allowedHosts.map((h) => h.toLowerCase()));
    if (!allowedSet.has(host)) {
      throw new Error(`SAFE_HTTP_HOST_NOT_ALLOWED:${host}`);
    }
  }
  const isLocalLiteral = host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (allowLoopbackForTest && isLocalLiteral) return;

  if (isBlockedSsrfAddress(host)) {
    throw new Error(`SAFE_HTTP_SSRF_BLOCKED:${host}`);
  }
  const bareHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (net.isIP(bareHost) === 0) {
    let records;
    if (Number.isFinite(deadlineMs)) {
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) throw new Error('SAFE_HTTP_TIMEOUT');
      let dnsTimer;
      try {
        records = await Promise.race([
          dnsLookupFn(bareHost, { all: true, verbatim: true }),
          new Promise((_, reject) => {
            dnsTimer = setTimeout(() => reject(new Error('SAFE_HTTP_TIMEOUT')), remaining);
            dnsTimer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(dnsTimer);
      }
    } else {
      records = await dnsLookupFn(bareHost, { all: true, verbatim: true });
    }
    if (!records || records.length === 0) {
      throw new Error(`SAFE_HTTP_DNS_EMPTY:${host}`);
    }
    for (const rec of records) {
      if (isBlockedSsrfAddress(rec.address)) {
        throw new Error(`SAFE_HTTP_SSRF_DNS_BLOCKED:${rec.address}`);
      }
    }
    return records[0].address;
  }
  return bareHost;
}

function parseRetryAfterMs(headerVal, maxRetryAfterMs) {
  if (!headerVal) return 0;
  const trimmed = String(headerVal).trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, maxRetryAfterMs);
  }
  const dt = Date.parse(trimmed);
  if (Number.isFinite(dt)) {
    return Math.max(0, Math.min(dt - Date.now(), maxRetryAfterMs));
  }
  return 0;
}

function pinnedRequest(urlObj, pinnedIp, { method, headers, body, signal, maxResponseBytes }) {
  const isHttps = urlObj.protocol === 'https:';
  const transport = isHttps ? https : http;
  const reqHeaders = { ...headers };
  const hasHostHeader = Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'host');
  if (!hasHostHeader) reqHeaders.Host = urlObj.host;
  const hasAcceptEnc = Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'accept-encoding');
  if (!hasAcceptEnc) reqHeaders['Accept-Encoding'] = 'identity';
  const bareTlsHost = urlObj.hostname.startsWith('[') && urlObj.hostname.endsWith(']')
    ? urlObj.hostname.slice(1, -1)
    : urlObj.hostname;
  const useSni = isHttps && net.isIP(bareTlsHost) === 0;
  const bodyBuf = body === undefined || body === null
    ? null
    : (Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
  if (bodyBuf && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
    reqHeaders['Content-Length'] = String(bodyBuf.length);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request(
      {
        protocol: urlObj.protocol,
        hostname: pinnedIp || urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method,
        headers: reqHeaders,
        // Preserve TLS SNI & certificate hostname check against original DNS hostname (omit SNI for IP literals per RFC 6066)
        ...(isHttps ? { ...(useSni ? { servername: bareTlsHost } : {}), rejectUnauthorized: true } : {}),
        // Bypass HTTP(S)_PROXY env vars completely (never route pinned socket through proxy)
        agent: false,
      },
      (res) => {
        const status = res.statusCode || 0;
        const headersOut = Object.fromEntries(
          Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v ?? '')]),
        );
        if (REDIRECT_STATUSES.has(status)) {
          res.destroy();
          if (!settled) {
            settled = true;
            resolve({ status, headers: headersOut, bodyBuffer: Buffer.alloc(0) });
          }
          return;
        }
        const chunks = [];
        let totalBytes = 0;
        res.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxResponseBytes) {
            res.destroy();
            req.destroy();
            fail(new Error(`SAFE_HTTP_RESPONSE_TOO_LARGE:${totalBytes}`));
            return;
          }
          chunks.push(buf);
        });
        res.on('error', fail);
        res.on('end', () => {
          if (!settled) {
            settled = true;
            resolve({ status, headers: headersOut, bodyBuffer: Buffer.concat(chunks) });
          }
        });
      },
    );

    const onAbort = () => {
      req.destroy(new Error('SAFE_HTTP_TIMEOUT'));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => signal.removeEventListener('abort', onAbort));
    }
    req.on('error', fail);
    if (bodyBuf) req.end(bodyBuf);
    else req.end();
  });
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'idempotency-key',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-csrf-token',
]);

function stripSensitiveHeadersForCrossOrigin(headersObj) {
  const clean = {};
  for (const [k, v] of Object.entries(headersObj || {})) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase())) {
      clean[k] = v;
    }
  }
  return clean;
}

export async function safeFetch(urlStr, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 10_000,
    maxResponseBytes = 2 * 1024 * 1024,
    maxRedirects = 3,
    maxRetries = 1,
    maxRetryAfterMs = 2000,
    idempotencyKey = null,
    allowedHosts = null,
    allowLoopbackForTest = false,
    dnsLookupFn = dns.lookup,
  } = options;

  let currentMethod = String(method).toUpperCase();
  let currentBody = body;
  let currentHeaders = { ...headers };
  const hasIdempKey = typeof idempotencyKey === 'string' && idempotencyKey.trim().length > 0;
  if (hasIdempKey) {
    currentHeaders['Idempotency-Key'] = idempotencyKey.trim();
  }

  let currentUrl = new URL(urlStr);
  let redirects = 0;
  const overallDeadlineMs = Date.now() + timeoutMs * (maxRedirects + maxRetries + 1);

  for (let attempt = 0; ; attempt++) {
    const remainingMs = overallDeadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new Error('SAFE_HTTP_TIMEOUT');
    }
    const pinnedIp = await assertSafeOutboundUrl(currentUrl, { allowLoopbackForTest, allowedHosts, deadlineMs: overallDeadlineMs, dnsLookupFn });
    const hasCurrentIdempKey = Object.keys(currentHeaders).some((k) => k.toLowerCase() === 'idempotency-key' && String(currentHeaders[k] || '').trim().length > 0);
    const canRetry = IDEMPOTENT_METHODS.has(currentMethod) || hasCurrentIdempKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, remainingMs));
    timer.unref?.();

    try {
      const response = await pinnedRequest(currentUrl, pinnedIp, {
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody,
        signal: controller.signal,
        maxResponseBytes,
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.location;
        if (!location) {
          throw new Error(`SAFE_HTTP_REDIRECT_NO_LOCATION:${response.status}`);
        }
        if (redirects >= maxRedirects) {
          throw new Error(`SAFE_HTTP_TOO_MANY_REDIRECTS:${redirects}`);
        }
        const prevOrigin = currentUrl.origin;
        const nextUrl = new URL(location, currentUrl);
        await assertSafeOutboundUrl(nextUrl, { allowLoopbackForTest, allowedHosts, deadlineMs: overallDeadlineMs, dnsLookupFn });
        if (nextUrl.origin !== prevOrigin) {
          currentHeaders = stripSensitiveHeadersForCrossOrigin(currentHeaders);
          if (currentMethod !== 'GET' && currentMethod !== 'HEAD') {
            currentMethod = 'GET';
            currentBody = undefined;
            for (const k of Object.keys(currentHeaders)) {
              if (k.toLowerCase() === 'content-length' || k.toLowerCase() === 'content-type') {
                delete currentHeaders[k];
              }
            }
          }
        } else if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === 'POST')) {
          currentMethod = 'GET';
          currentBody = undefined;
          for (const k of Object.keys(currentHeaders)) {
            if (k.toLowerCase() === 'content-length' || k.toLowerCase() === 'content-type') {
              delete currentHeaders[k];
            }
          }
        }
        // Always update Host header if caller set one manually on previous origin
        for (const k of Object.keys(currentHeaders)) {
          if (k.toLowerCase() === 'host') delete currentHeaders[k];
        }
        redirects++;
        currentUrl = nextUrl;
        attempt = -1;
        continue;
      }

      if ((response.status === 429 || response.status === 503) && canRetry && attempt < maxRetries) {
        const waitMs = parseRetryAfterMs(response.headers['retry-after'], maxRetryAfterMs);
        const cappedWaitMs = Math.min(waitMs, Math.max(0, overallDeadlineMs - Date.now()));
        if (cappedWaitMs > 0) {
          await new Promise((r) => setTimeout(r, cappedWaitMs));
        }
        continue;
      }

      return {
        status: response.status,
        ok: response.status >= 200 && response.status < 300,
        url: currentUrl.toString(),
        headers: response.headers,
        bodyBuffer: response.bodyBuffer,
        bodyText: response.bodyBuffer.toString('utf8'),
        redirects,
        attempts: attempt + 1,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

// ============================================================================
// 4. SqliteIdempotencyStore (WAL-enforced, STRICT, schema handshake, 2-phase)
// ============================================================================

export const IDEMPOTENCY_SCHEMA_VERSION = 1;

export class SqliteIdempotencyStore {
  constructor(dbPath, { expectedMaxSchemaVersion = IDEMPOTENCY_SCHEMA_VERSION, busyTimeoutMs = 5000, synchronous = 'FULL' } = {}) {
    if (typeof dbPath !== 'string' || !dbPath.trim()) {
      throw new Error('SQLITE_DB_PATH_REQUIRED');
    }
    if (dbPath !== ':memory:') {
      if (/[\u0000-\u001f\u007f]/.test(dbPath)) {
        throw new Error('SQLITE_DB_PATH_INVALID_CONTROL_CHAR');
      }
      if (/^\\\\/.test(dbPath) || /^\/\//.test(dbPath)) {
        throw new Error('SQLITE_DB_PATH_UNC_REJECTED');
      }
      const normSegs = dbPath.replace(/\\/g, '/').split('/');
      if (normSegs.includes('..')) {
        throw new Error('SQLITE_DB_PATH_TRAVERSAL_REJECTED');
      }
    }
    const syncUpper = String(synchronous).toUpperCase();
    if (!['FULL', 'NORMAL', 'EXTRA'].includes(syncUpper)) {
      throw new Error(`SQLITE_INVALID_SYNCHRONOUS:${synchronous}`);
    }
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    try {
      this._initPragmas({ busyTimeoutMs, synchronous: syncUpper, isMemory: dbPath === ':memory:' });
      this._handshakeAndMigrate(expectedMaxSchemaVersion);
    } catch (err) {
      try { this.db.close(); } catch { /* ignore */ }
      throw err;
    }
  }

  _initPragmas({ busyTimeoutMs, synchronous, isMemory }) {
    this.db.exec(`PRAGMA busy_timeout = ${Math.max(100, Math.floor(busyTimeoutMs))};`);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(`PRAGMA synchronous = ${synchronous};`);
    this.db.exec('PRAGMA wal_autocheckpoint = 1000;');
    if (!isMemory) {
      const modeRow = this.db.prepare('PRAGMA journal_mode = WAL;').get();
      const mode = String(modeRow?.journal_mode || '').toLowerCase();
      if (mode !== 'wal') {
        throw new Error(`SQLITE_WAL_ENFORCEMENT_FAILED:got=${mode}`);
      }
    }
  }

  _handshakeAndMigrate(expectedMaxSchemaVersion) {
    // Perform schema_version handshake INSIDE BEGIN IMMEDIATE to prevent
    // concurrent migration races between check and table creation.
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS schema_meta (
          key TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        ) STRICT;
      `);
      const row = this.db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
      if (row && Number(row.value) > expectedMaxSchemaVersion) {
        throw new Error(`SCHEMA_VERSION_TOO_NEW:${row.value}>${expectedMaxSchemaVersion}`);
      }
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS idempotency_keys (
          scope TEXT NOT NULL,
          key TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('in_flight', 'done', 'failed')),
          fence_token TEXT NOT NULL,
          response_json TEXT,
          lease_expires_at_ms INTEGER NOT NULL,
          expires_at_ms INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL,
          PRIMARY KEY (scope, key)
        ) STRICT;
      `);
      this.db.prepare(`
        INSERT INTO schema_meta (key, value) VALUES ('schema_version', ?)
        ON CONFLICT(key) DO UPDATE SET value = MAX(schema_meta.value, excluded.value)
      `).run(IDEMPOTENCY_SCHEMA_VERSION);
      this.db.exec('COMMIT;');
    } catch (err) {
      try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  claim({ scope, key, payloadHash, leaseMs = 30_000, ttlMs = 86_400_000, nowWallMs = Date.now() }) {
    if (!scope || !key || !payloadHash) throw new Error('IDEMPOTENCY_INVALID_INPUT');
    const token = crypto.randomUUID();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.db
        .prepare('SELECT payload_hash, status, response_json, lease_expires_at_ms, expires_at_ms FROM idempotency_keys WHERE scope = ? AND key = ?')
        .get(scope, key);

      if (existing) {
        if (existing.status === 'done' && existing.expires_at_ms > nowWallMs) {
          if (existing.payload_hash !== payloadHash) {
            throw new Error('IDEMPOTENCY_CONFLICT');
          }
          this.db.exec('COMMIT;');
          return { state: 'replay', responseJson: existing.response_json };
        }
        if (existing.status === 'in_flight' && existing.lease_expires_at_ms > nowWallMs) {
          if (existing.payload_hash !== payloadHash) {
            throw new Error('IDEMPOTENCY_CONFLICT');
          }
          this.db.exec('COMMIT;');
          return { state: 'in_flight' };
        }
        // Expired `in_flight` or expired `done` or `failed`: reclaim atomically with new fencing token.
        this.db.prepare(`
          UPDATE idempotency_keys
          SET payload_hash = ?, status = 'in_flight', fence_token = ?, response_json = NULL,
              lease_expires_at_ms = ?, expires_at_ms = ?, updated_at_ms = ?
          WHERE scope = ? AND key = ?
        `).run(payloadHash, token, nowWallMs + leaseMs, nowWallMs + ttlMs, nowWallMs, scope, key);
        this.db.exec('COMMIT;');
        return { state: 'claimed', token, reclaimed: true };
      }

      this.db.prepare(`
        INSERT INTO idempotency_keys (scope, key, payload_hash, status, fence_token, response_json, lease_expires_at_ms, expires_at_ms, updated_at_ms)
        VALUES (?, ?, ?, 'in_flight', ?, NULL, ?, ?, ?)
      `).run(scope, key, payloadHash, token, nowWallMs + leaseMs, nowWallMs + ttlMs, nowWallMs);
      this.db.exec('COMMIT;');
      return { state: 'claimed', token, reclaimed: false };
    } catch (err) {
      try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  commit({ scope, key, token, responseJson = '{}', ttlMs = 86_400_000, nowWallMs = Date.now() }) {
    const safeResponse = redactSecrets(typeof responseJson === 'string' ? responseJson : JSON.stringify(responseJson));
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const res = this.db.prepare(`
        UPDATE idempotency_keys
        SET status = 'done', response_json = ?, expires_at_ms = ?, updated_at_ms = ?
        WHERE scope = ? AND key = ? AND fence_token = ? AND status = 'in_flight'
      `).run(safeResponse, nowWallMs + ttlMs, nowWallMs, scope, key, token);
      if (res.changes !== 1) {
        throw new Error('IDEMPOTENCY_TOKEN_MISMATCH');
      }
      this.db.exec('COMMIT;');
      return { committed: true, responseJson: safeResponse };
    } catch (err) {
      try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  fail({ scope, key, token, nowWallMs = Date.now() }) {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const res = this.db.prepare(`
        UPDATE idempotency_keys
        SET status = 'failed', updated_at_ms = ?
        WHERE scope = ? AND key = ? AND fence_token = ? AND status = 'in_flight'
      `).run(nowWallMs, scope, key, token);
      if (res.changes !== 1) {
        throw new Error('IDEMPOTENCY_TOKEN_MISMATCH');
      }
      this.db.exec('COMMIT;');
      return { failed: true };
    } catch (err) {
      try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  reapExpiredInFlight(nowWallMs = Date.now()) {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const res = this.db.prepare(`
        UPDATE idempotency_keys
        SET status = 'failed', updated_at_ms = ?
        WHERE status = 'in_flight' AND lease_expires_at_ms <= ?
      `).run(nowWallMs, nowWallMs);
      this.db.exec('COMMIT;');
      return res.changes;
    } catch (err) {
      try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  gcExpiredDone(nowWallMs = Date.now()) {
    // Strictly NEVER deletes live `in_flight` leases.
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const res = this.db.prepare(`
        DELETE FROM idempotency_keys
        WHERE status IN ('done', 'failed') AND expires_at_ms <= ?
      `).run(nowWallMs);
      this.db.exec('COMMIT;');
      return res.changes;
    } catch (err) {
      try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  }

  checkpointTruncate() {
    if (this.dbPath === ':memory:') return null;
    return this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
  }

  getJournalMode() {
    return String(this.db.prepare('PRAGMA journal_mode;').get()?.journal_mode || '').toLowerCase();
  }

  close() {
    this.db.close();
  }
}
