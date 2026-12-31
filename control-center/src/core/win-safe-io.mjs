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

function sleepSync(ms) {
  const buf = new SharedArrayBuffer(4);
  const arr = new Int32Array(buf);
  Atomics.wait(arr, 0, 0, Math.max(1, ms));
}

let cachedCurrentUserSid = null;

function resolveSystem32Binary(exeName) {
  if (process.platform !== 'win32') return exeName;
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidate = path.join(sysRoot, 'System32', exeName);
  return fsSync.existsSync(candidate) ? candidate : exeName;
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

/**
 * Replace inherited NTFS ACLs with explicit FullControl grants limited to
 * the current user SID, SYSTEM (S-1-5-18), and Administrators (S-1-5-32-544).
 * Uses well-known SIDs so behavior is locale-independent on Windows.
 */
export function hardenNtfsDaclSync(targetPath, { isDir = false, strict = true, fresh = false } = {}) {
  if (process.platform !== 'win32') {
    return { ok: true, skipped: true, reason: 'NON_WIN32' };
  }
  const absPath = path.resolve(String(targetPath || ''));
  try {
    const lst = fsSync.lstatSync(absPath);
    if (lst.isSymbolicLink()) {
      throw new Error(`SYMLINK_REFUSED:${absPath}`);
    }
    const sid = resolveCurrentUserSidSync();
    const inheritFlags = isDir ? '(OI)(CI)F' : 'F';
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
        isDir
          ? '$acl = [Security.AccessControl.DirectorySecurity]::new()'
          : '$acl = [Security.AccessControl.FileSecurity]::new()',
        '$acl.SetAccessRuleProtection($true, $false)',
        isDir
          ? '$inh = [Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit"; $prop = [Security.AccessControl.PropagationFlags]"None"; foreach ($s in @($me,$sys,$adm)) { $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($s, "FullControl", $inh, $prop, "Allow")) }; [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($t), $acl)'
          : 'foreach ($s in @($me,$sys,$adm)) { $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($s, "FullControl", "Allow")) }; [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($t), $acl)',
      ].join('; ');
      execFileSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript], {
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

export async function hardenNtfsDacl(targetPath, opts = {}) {
  return hardenNtfsDaclSync(targetPath, opts);
}

/**
 * Inspect NTFS DACL entries for a local path via locale-independent icacls output.
 */
export function inspectNtfsDaclSync(targetPath) {
  if (process.platform !== 'win32') {
    return { ok: true, skipped: true, path: path.resolve(String(targetPath || '')), inheritedCount: 0, entries: [], raw: '' };
  }
  const absPath = path.resolve(String(targetPath || ''));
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
export function probeProcessStartTime(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return { alive: false, startTime: '' };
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
  const pid = Number(meta.pid || 0);
  if (pid > 0) {
    const probed = probeProcessStartTime(pid);
    if (!probed.alive) return true;
    if (meta.startTime && probed.startTime && meta.startTime !== probed.startTime) {
      // PID was reused by a different OS process!
      return true;
    }
  }
  return ageMs > staleMs;
}

/**
 * Acquire a crash-safe two-layer cross-process writer lock:
 * - Layer 1: staged lock directory
 * - Layer 2: exclusive `wx` `0o600` owner token file with PID + OS StartTime
 * - Release fences mtime to RETIRED_MTIME_SEC (FAT-safe sentinel) before unlink.
 */
export function acquireTwoLayerWriterLock(lockBasePath, { staleMs = 30_000, timeoutMs = 5_000 } = {}) {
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

  while (true) {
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
        lockDir,
        token: myToken,
        release() {
          if (released) return;
          released = true;
          try {
            if (fsSync.existsSync(tokenFile)) {
              const cur = JSON.parse(fsSync.readFileSync(tokenFile, 'utf8'));
              if (cur?.token !== myToken) return;
              // FAT-safe retired sentinel before unlinking
              fsSync.utimesSync(tokenFile, RETIRED_MTIME_SEC, RETIRED_MTIME_SEC);
              fsSync.rmSync(tokenFile, { force: true });
            }
            fsSync.rmdirSync(lockDir);
          } catch {
            // best-effort release
          }
        },
      };
    }

    // Attempt stale reclamation behind `.reap` guard
    let reapFd = null;
    try {
      reapFd = fsSync.openSync(reapFile, 'wx', 0o600);
      let meta = null;
      if (fsSync.existsSync(tokenFile)) {
        const st = fsSync.statSync(tokenFile);
        if (Math.floor(st.mtimeMs / 1000) === RETIRED_MTIME_SEC) {
          fsSync.rmSync(tokenFile, { force: true });
          fsSync.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
        try { meta = JSON.parse(fsSync.readFileSync(tokenFile, 'utf8')); } catch { meta = null; }
      } else {
        const dst = fsSync.statSync(lockDir);
        if (Date.now() - dst.mtimeMs > Math.min(staleMs, 5_000)) {
          fsSync.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      }
      if (meta && isLockStale(meta, staleMs)) {
        fsSync.rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
    } catch {
      // another reaper or transient race
    } finally {
      if (reapFd !== null) {
        try { fsSync.closeSync(reapFd); } catch { /* ignore */ }
        fsSync.rmSync(reapFile, { force: true });
      }
    }

    if (Date.now() >= deadline) break;
    sleepSync(30);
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
} = {}) {
  const absPath = path.resolve(filePath);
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
    await fs.copyFile(absPath, backupPath);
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
