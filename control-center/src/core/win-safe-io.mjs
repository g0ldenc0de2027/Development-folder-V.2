import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

/**
 * Windows-safe two-layer writer locks (PID + OS StartTime reuse guard + FAT-safe
 * retired mtime fencing), hardlink/symlink-refusing atomic writes with displaced-writer
 * hash verification, SHA-256 project state keys, and timeout-boxed ReDoS-safe matcher.
 * Clean-room implementation for Wave 3 (T-588: DF-OBS-10, DF-AGT-10, IMP-0235, IMP-0236).
 */

export const RETIRED_MTIME_SEC = 315532800; // 1980-01-01T00:00:00Z (FAT-safe sentinel)

const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

let cachedCurrentUserSid = null;

function resolveSystem32Binary(exeName) {
  if (process.platform !== 'win32') return exeName;
  const sysCandidates = [process.env.SystemRoot, process.env.WINDIR, 'C:\\Windows'];
  const sysRoot = sysCandidates.find((c) => typeof c === 'string' && c.trim() && path.isAbsolute(c.trim()));
  if (!sysRoot) {
    throw new Error(`NTFS_ACL_SYSTEM_ROOT_INVALID:${exeName}`);
  }
  const candidate = path.join(sysRoot.trim(), 'System32', exeName);
  if (!fsSync.existsSync(candidate)) {
    throw new Error(`NTFS_ACL_SYSTEM32_BINARY_MISSING:${candidate}`);
  }
  return candidate;
}

function resolveCurrentUserSidSync() {
  if (cachedCurrentUserSid) return cachedCurrentUserSid;
  const out = execFileSync(resolveSystem32Binary('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const match = out.match(/S-1-[0-9-]+/i);
  if (!match) {
    throw new Error(`NTFS_ACL_SID_RESOLUTION_FAILED:${out.slice(0, 80)}`);
  }
  cachedCurrentUserSid = match[0];
  return cachedCurrentUserSid;
}

function resolveTrustedPwshExe() {
  if (process.platform !== 'win32') return 'pwsh';
  const candidates = [];
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf64 = process.env.ProgramW6432 || '';
  candidates.push(path.join(pf, 'PowerShell', '7', 'pwsh.exe'));
  candidates.push(path.join(pf, 'PowerShell', '7-preview', 'pwsh.exe'));
  if (pf64 && pf64.toLowerCase() !== pf.toLowerCase()) {
    candidates.push(path.join(pf64, 'PowerShell', '7', 'pwsh.exe'));
    candidates.push(path.join(pf64, 'PowerShell', '7-preview', 'pwsh.exe'));
  }
  for (const cand of candidates) {
    try {
      if (path.isAbsolute(cand) && fsSync.existsSync(cand) && fsSync.statSync(cand).isFile()) return cand;
    } catch {}
  }
  throw new Error('NTFS_ACL_PWSH_NOT_FOUND');
}

const WIN_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

function validateSafeWindowsPath(filePath, { allowedRoot = null } = {}) {
  const raw = String(filePath ?? '');
  if (!raw || raw.includes('\0')) {
    throw new Error(`INVALID_PATH:${raw}`);
  }
  if (/^\\\\[?.]\\/.test(raw)) {
    throw new Error(`DEVICE_PREFIX_REFUSED:${raw}`);
  }
  // Reject NTFS Alternate Data Streams (any ':' after optional drive letter prefix C:)
  const afterDrive = /^[A-Za-z]:[\\/]/.test(raw) ? raw.slice(2) : raw;
  if (afterDrive.includes(':')) {
    throw new Error(`ADS_PATH_REFUSED:${raw}`);
  }
  const segments = afterDrive.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..') continue;
    if (/[. ]$/.test(seg)) {
      throw new Error(`TRAILING_DOT_OR_SPACE_REFUSED:${raw}`);
    }
    if (WIN_RESERVED_DEVICE_RE.test(seg)) {
      throw new Error(`RESERVED_DEVICE_NAME_REFUSED:${seg}`);
    }
  }
  const absPath = path.resolve(raw);
  if (allowedRoot) {
    const absRoot = path.resolve(allowedRoot);
    const rel = path.relative(absRoot, absPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`PATH_OUTSIDE_ROOT_REFUSED:${absPath}`);
    }
  }
  // Reject symlink/reparse point on any existing ancestor directory
  let probe = path.dirname(absPath);
  while (true) {
    try {
      const lst = fsSync.lstatSync(probe);
      if (lst.isSymbolicLink()) {
        throw new Error(`PARENT_SYMLINK_REFUSED:${probe}`);
      }
    } catch (err) {
      if (String(err?.message || '').startsWith('PARENT_SYMLINK_REFUSED:')) throw err;
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        throw new Error(`PARENT_INSPECTION_FAILED:${probe}:${err?.code || err?.message || err}`);
      }
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return absPath;
}

function resolveValidatedAclPath(targetPath) {
  if (typeof targetPath !== 'string') throw new Error('NTFS_ACL_EMPTY_PATH');
  const trimmed = targetPath.trim();
  if (!trimmed) throw new Error('NTFS_ACL_EMPTY_PATH');
  return path.resolve(trimmed);
}

/**
 * Replace inherited NTFS ACLs with explicit FullControl grants limited to
 * the current user SID, SYSTEM (S-1-5-18), and Administrators (S-1-5-32-544).
 * Uses well-known SIDs so behavior is locale-independent on Windows.
 */
export function hardenNtfsDaclSync(targetPath, { isDir = false, strict = true, fresh = false } = {}) {
  if (process.platform !== 'win32') {
    return { ok: true, skipped: true, reason: 'NON_WIN32' };
  }
  const absPath = resolveValidatedAclPath(targetPath);
  try {
    const lst = fsSync.lstatSync(absPath);
    if (lst.isSymbolicLink()) {
      throw new Error(`SYMLINK_REFUSED:${absPath}`);
    }
    const sid = resolveCurrentUserSidSync();
    const effectiveIsDir = Boolean(isDir) || lst.isDirectory();
    const inheritFlags = effectiveIsDir ? '(OI)(CI)F' : 'F';
    if (fresh) {
      execFileSync(
        resolveSystem32Binary('icacls.exe'),
        [
          absPath,
          '/inheritance:r',
          '/grant:r',
          `*${sid}:${inheritFlags}`,
          `*S-1-5-18:${inheritFlags}`,
          `*S-1-5-32-544:${inheritFlags}`,
        ],
        { encoding: 'utf8', timeout: 10_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      return { ok: true, skipped: false, path: absPath, sid };
    }
    execFileSync(
      resolveSystem32Binary('icacls.exe'),
      [
        absPath,
        '/inheritance:r',
        '/remove:g',
        '*S-1-1-0',
        '*S-1-5-11',
        '*S-1-5-32-545',
        '*S-1-5-32-546',
        '/grant:r',
        `*${sid}:${inheritFlags}`,
        `*S-1-5-18:${inheritFlags}`,
        `*S-1-5-32-544:${inheritFlags}`,
      ],
      { encoding: 'utf8', timeout: 10_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const check = inspectNtfsDaclSync(absPath);
    if (check.inheritedCount > 0 || check.entries.length > 3) {
      // Fallback for arbitrary explicit non-well-known SIDs: rebuild DACL cleanly via .NET ACL API.
      const escaped = absPath.replace(/'/g, "''");
      const psScript = [
        '$ErrorActionPreference = "Stop"',
        `$t = '${escaped}'`,
        `$me = [Security.Principal.SecurityIdentifier]::new('${sid}')`,
        '$sys = [Security.Principal.SecurityIdentifier]::new("S-1-5-18")',
        '$adm = [Security.Principal.SecurityIdentifier]::new("S-1-5-32-544")',
        effectiveIsDir
          ? '$acl = [Security.AccessControl.DirectorySecurity]::new()'
          : '$acl = [Security.AccessControl.FileSecurity]::new()',
        '$acl.SetAccessRuleProtection($true, $false)',
        effectiveIsDir
          ? '$inh = [Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit"; $prop = [Security.AccessControl.PropagationFlags]"None"; foreach ($s in @($me,$sys,$adm)) { $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($s, "FullControl", $inh, $prop, "Allow")) }; [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($t), $acl)'
          : 'foreach ($s in @($me,$sys,$adm)) { $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($s, "FullControl", "Allow")) }; [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($t), $acl)',
      ].join('; ');
      execFileSync(resolveTrustedPwshExe(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    return { ok: true, skipped: false, path: absPath, sid };
  } catch (err) {
    if (strict || String(err?.message || '').startsWith('SYMLINK_REFUSED:')) {
      throw err;
    }
    return { ok: false, skipped: false, path: absPath, error: String(err?.message || err).slice(0, 200) };
  }
}

async function hardenNtfsDacl(targetPath, opts = {}) {
  return hardenNtfsDaclSync(targetPath, opts);
}

/**
 * Inspect NTFS DACL entries for a local path via locale-independent icacls output.
 */
export function inspectNtfsDaclSync(targetPath) {
  if (process.platform !== 'win32') {
    return { ok: true, skipped: true, path: resolveValidatedAclPath(targetPath), inheritedCount: 0, entries: [], raw: '' };
  }
  const absPath = resolveValidatedAclPath(targetPath);
  const raw = execFileSync(resolveSystem32Binary('icacls.exe'), [absPath], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const entries = [];
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    if (/^Successfully processed|^Успешно обработано/i.test(line)) continue;
    if (i === 0 && line.toLowerCase().startsWith(absPath.toLowerCase())) {
      line = line.slice(absPath.length).trim();
    }
    if (!line || !line.includes(':')) continue;
    const inherited = /\(I\)/i.test(line);
    entries.push({ raw: line, inherited });
  }
  const inheritedCount = entries.filter((entry) => entry.inherited).length;
  return { ok: true, skipped: false, path: absPath, inheritedCount, entries, raw };
}

/**
 * Compute collision-free SHA-256 project state key (defeats /work/a/b vs /work/a_b aliasing).
 */
export function computeProjectStateKey(projectDir) {
  const normalized = path.resolve(String(projectDir || '.')).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  return sha256Hex(normalized);
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Probe OS process liveness and StartTime (with `windowsHide: true` on Win32)
 * to prevent PID-reuse false positives during stale-lock reclamation.
 */
function probeProcessStartTime(pid) {
  const num = Number(pid);
  if (!isPidAlive(num)) return { alive: false, startTime: '' };
  if (process.platform !== 'win32') {
    return { alive: true, startTime: '' };
  }
  try {
    const out = execFileSync(
      'pwsh',
      [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${num}" -ErrorAction SilentlyContinue).CreationDate.ToUniversalTime().ToString('o')`,
      ],
      { encoding: 'utf8', timeout: 2500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    return { alive: true, startTime: out };
  } catch {
    return { alive: true, startTime: '' };
  }
}

function sweepStaleTemps(dirPath, maxAgeMs = 60_000) {
  try {
    const now = Date.now();
    for (const entry of fsSync.readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.tmp')) continue;
      const full = path.join(dirPath, entry.name);
      try {
        const st = fsSync.statSync(full);
        if (now - st.mtimeMs > maxAgeMs) fsSync.rmSync(full, { force: true });
      } catch {
        // ignore concurrent cleanup
      }
    }
  } catch {
    // ignore missing dir
  }
}

function isLockStale(meta, staleMs) {
  if (!meta || typeof meta !== 'object') return false;
  const ageMs = Date.now() - Number(meta.createdAtMs || 0);
  if (ageMs < 0) return false;
  if (meta.pid !== undefined && meta.pid !== null) {
    const probed = probeProcessStartTime(meta.pid);
    if (!probed.alive) return true;
    if (meta.startTime && probed.startTime && meta.startTime !== probed.startTime) {
      // PID was reused by a different OS process!
      return true;
    }
    // Live process with matching StartTime (or unknown StartTime): NEVER reap.
    return false;
  }
  return ageMs > staleMs;
}

function tryAcquireLockOnce(lockDir, tokenFile, reapFile, payload, staleMs) {
  let dirCreated = false;
  try {
    fsSync.mkdirSync(lockDir);
    dirCreated = true;
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
  }

  if (dirCreated) {
    const fd = fsSync.openSync(tokenFile, 'wx', 0o600);
    try {
      fsSync.writeFileSync(fd, `${JSON.stringify(payload)}\n`, 'utf8');
    } finally {
      fsSync.closeSync(fd);
    }
    let released = false;
    return {
      acquired: true,
      handle: {
        lockDir,
        token: payload.token,
        release() {
          if (released) return;
          released = true;
          try {
            if (fsSync.existsSync(tokenFile)) {
              const cur = JSON.parse(fsSync.readFileSync(tokenFile, 'utf8'));
              if (cur?.token !== payload.token) return;
              // FAT-safe retired sentinel before unlinking
              fsSync.utimesSync(tokenFile, RETIRED_MTIME_SEC, RETIRED_MTIME_SEC);
              fsSync.rmSync(tokenFile, { force: true });
            }
            fsSync.rmdirSync(lockDir);
          } catch {
            // best-effort release
          }
        },
      },
    };
  }

  // Attempt stale reclamation behind ownership-verified `.reap` guard
  let reapToken = '';
  let reapOwned = false;
  try {
    try {
      const rfd = fsSync.openSync(reapFile, 'wx', 0o600);
      reapToken = crypto.randomBytes(12).toString('hex');
      try {
        fsSync.writeFileSync(rfd, `${JSON.stringify({ pid: process.pid, startTime: payload.startTime, token: reapToken, createdAtMs: Date.now() })}\n`, 'utf8');
      } finally {
        fsSync.closeSync(rfd);
      }
      reapOwned = true;
    } catch (openErr) {
      if (openErr?.code === 'EEXIST') {
        try {
          const rst = fsSync.statSync(reapFile);
          let rmeta = null;
          try { rmeta = JSON.parse(fsSync.readFileSync(reapFile, 'utf8')); } catch { rmeta = null; }
          const reapDead = rmeta ? isLockStale(rmeta, staleMs) : (Date.now() - rst.mtimeMs > Math.min(staleMs, 5_000));
          if (reapDead) {
            fsSync.rmSync(reapFile, { force: true });
          }
        } catch {
          // ignore concurrent reaper cleanup
        }
      }
      return { acquired: false, retryNow: false };
    }

    let meta = null;
    if (fsSync.existsSync(tokenFile)) {
      const st = fsSync.statSync(tokenFile);
      if (Math.floor(st.mtimeMs / 1000) === RETIRED_MTIME_SEC) {
        fsSync.rmSync(tokenFile, { force: true });
        try { fsSync.rmdirSync(lockDir); } catch { /* another owner may have recreated */ }
        return { acquired: false, retryNow: true };
      }
      try {
        meta = JSON.parse(fsSync.readFileSync(tokenFile, 'utf8'));
      } catch {
        meta = null;
      }
      if (!meta || typeof meta !== 'object') {
        if (Date.now() - st.mtimeMs > Math.min(staleMs, 5_000)) {
          fsSync.rmSync(tokenFile, { force: true });
          try { fsSync.rmdirSync(lockDir); } catch { /* another owner may have recreated */ }
          return { acquired: false, retryNow: true };
        }
      }
    } else {
      const dst = fsSync.statSync(lockDir);
      if (Date.now() - dst.mtimeMs > Math.min(staleMs, 5_000)) {
        try { fsSync.rmdirSync(lockDir); } catch { /* another owner may have written owner.json */ }
        return { acquired: false, retryNow: true };
      }
    }
    if (meta && isLockStale(meta, staleMs)) {
      fsSync.rmSync(tokenFile, { force: true });
      try { fsSync.rmdirSync(lockDir); } catch { /* another owner may have acquired */ }
      return { acquired: false, retryNow: true };
    }
  } catch {
    // another reaper or transient race
  } finally {
    if (reapOwned) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          if (fsSync.existsSync(reapFile)) {
            const curReap = JSON.parse(fsSync.readFileSync(reapFile, 'utf8'));
            if (curReap?.token !== reapToken) break;
          }
          fsSync.rmSync(reapFile, { force: true });
          break;
        } catch {
          // never throw out of finally to avoid starving callers
        }
      }
    }
  }

  return { acquired: false, retryNow: false };
}

function prepareWriterLock(lockBasePath, timeoutMs) {
  const lockDir = `${lockBasePath}.wlock`;
  const tokenFile = path.join(lockDir, 'owner.json');
  const reapFile = `${lockBasePath}.reap`;
  const parentDir = path.dirname(lockBasePath);
  fsSync.mkdirSync(parentDir, { recursive: true });
  sweepStaleTemps(parentDir);

  const myStartTime = probeProcessStartTime(process.pid).startTime;
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 5_000);
  const myToken = crypto.randomBytes(12).toString('hex');
  const payload = {
    pid: process.pid,
    startTime: myStartTime,
    token: myToken,
    createdAtMs: Date.now(),
  };
  return { lockDir, tokenFile, reapFile, deadline, payload };
}

/**
 * Acquire a crash-safe two-layer cross-process writer lock without blocking the event loop:
 * - Layer 1: staged lock directory
 * - Layer 2: exclusive `wx` `0o600` owner token file with PID + OS StartTime
 * - Release fences mtime to RETIRED_MTIME_SEC (FAT-safe sentinel) before unlink.
 */
export async function acquireTwoLayerWriterLockAsync(lockBasePath, { staleMs = 30_000, timeoutMs = 5_000 } = {}) {
  const { lockDir, tokenFile, reapFile, deadline, payload } = prepareWriterLock(lockBasePath, timeoutMs);
  while (true) {
    const step = tryAcquireLockOnce(lockDir, tokenFile, reapFile, payload, staleMs);
    if (step.acquired) return step.handle;
    if (step.retryNow) continue;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`WRITER_LOCK_TIMEOUT:${lockDir}`);
}

/**
 * Atomic file writer that:
 * - rejects symlinks and hardlinks (`nlink > 1`)
 * - verifies `expectedPrevHash` right before rename (`DISPLACED_WRITER_RACE`)
 * - writes temp file exclusively (`wx`, `mode`)
 * - creates optional `.df-bak` backup
 * - retries transient Windows rename errors (`EPERM`/`EBUSY`/`EACCES`)
 */
export async function writeFileAtomicAclSafe(filePath, content, {
  expectedPrevHash = null,
  createBackup = false,
  mode = 0o600,
  hardenWindowsAcl = true,
  allowedRoot = null,
} = {}) {
  const absPath = validateSafeWindowsPath(filePath, { allowedRoot });
  const dir = path.dirname(absPath);
  await fs.mkdir(dir, { recursive: true });

  let existed = false;
  let prevStat = null;
  try {
    const lst = await fs.lstat(absPath);
    if (lst.isSymbolicLink()) throw new Error(`SYMLINK_REFUSED:${absPath}`);
    if (lst.nlink > 1) throw new Error(`HARDLINK_REFUSED:${absPath}`);
    existed = true;
    prevStat = lst;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  if (expectedPrevHash !== null) {
    let actualHash = '';
    if (existed) {
      const prevBytes = await fs.readFile(absPath);
      actualHash = sha256Hex(prevBytes);
    }
    if (actualHash !== expectedPrevHash) {
      throw new Error('DISPLACED_WRITER_RACE');
    }
  }

  let backupPath = '';
  if (createBackup && existed) {
    backupPath = `${absPath}.df-bak`;
    try {
      const blst = await fs.lstat(backupPath);
      if (blst.isSymbolicLink()) throw new Error(`SYMLINK_REFUSED:${backupPath}`);
      if (blst.nlink > 1) throw new Error(`HARDLINK_REFUSED:${backupPath}`);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    const tmpBak = `${backupPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    let createdTmpBak = false;
    try {
      await fs.copyFile(absPath, tmpBak, fsSync.constants.COPYFILE_EXCL);
      createdTmpBak = true;
      try {
        const blstAfter = await fs.lstat(backupPath);
        if (blstAfter.isSymbolicLink()) throw new Error(`SYMLINK_REFUSED:${backupPath}`);
        if (blstAfter.nlink > 1) throw new Error(`HARDLINK_REFUSED:${backupPath}`);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      await fs.rename(tmpBak, backupPath);
      createdTmpBak = false;
    } catch (err) {
      if (createdTmpBak) {
        await fs.rm(tmpBak, { force: true }).catch(() => {});
      }
      throw err;
    }
  }

  const tmp = `${absPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fh = await fs.open(tmp, 'wx', mode);
  try {
    await fh.writeFile(content, 'utf8');
    await fh.sync().catch(() => {});
  } finally {
    await fh.close();
  }

  if (process.platform === 'win32' && mode === 0o600 && hardenWindowsAcl !== false) {
    const aclRes = await hardenNtfsDacl(tmp, { isDir: false, strict: true, fresh: true });
    if (!aclRes?.ok) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw new Error(`NTFS_ACL_HARDEN_FAILED:${aclRes?.error || 'UNKNOWN'}`);
    }
  }
  if (process.platform !== 'win32' && prevStat) {
    await fs.chmod(tmp, prevStat.mode & 0o777).catch(() => {});
  }

  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // Z2-013: Re-verify symlink/hardlink and expectedPrevHash immediately before rename (close TOCTOU window).
      let curExisted = false;
      try {
        const curLst = await fs.lstat(absPath);
        if (curLst.isSymbolicLink()) throw new Error(`SYMLINK_REFUSED:${absPath}`);
        if (curLst.nlink > 1) throw new Error(`HARDLINK_REFUSED:${absPath}`);
        curExisted = true;
      } catch (statErr) {
        if (statErr?.code !== 'ENOENT') throw statErr;
      }
      if (expectedPrevHash !== null) {
        const curHash = curExisted ? sha256Hex(await fs.readFile(absPath)) : '';
        if (curHash !== expectedPrevHash) {
          throw new Error('DISPLACED_WRITER_RACE');
        }
      }
      try {
        await fs.rename(tmp, absPath);
        return { ok: true, backupPath, hash: sha256Hex(Buffer.from(String(content), 'utf8')) };
      } catch (err) {
        if (!TRANSIENT_FS_CODES.has(err?.code) || attempt === 4) throw err;
        await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
      }
    }
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }

  return { ok: true, backupPath, hash: sha256Hex(Buffer.from(String(content), 'utf8')) };
}

/**
 * ReDoS-safe pattern matcher running inside a vm context with strict timeout.
 */
export function matchSubagentPatternSafe(pattern, input, { timeoutMs = 100 } = {}) {
  const safeTimeout = Math.max(10, Math.min(2000, Math.trunc(Number(timeoutMs) || 100)));
  try {
    const context = vm.createContext({
      pattern: String(pattern || ''),
      input: String(input || ''),
    });
    const matched = vm.runInContext(
      'new RegExp(pattern).test(input)',
      context,
      { timeout: safeTimeout },
    );
    return { ok: true, matched: Boolean(matched) };
  } catch (err) {
    const msg = String(err?.message || '');
    if (/timed out/i.test(msg)) {
      return { ok: false, matched: false, reason: 'REGEX_TIMEOUT' };
    }
    return { ok: false, matched: false, reason: 'INVALID_REGEX', detail: msg.slice(0, 120) };
  }
}
