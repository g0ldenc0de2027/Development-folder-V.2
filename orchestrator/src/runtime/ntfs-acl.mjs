import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

let cachedCurrentUserSid = null;

function resolveSystem32Binary(exeName) {
  if (process.platform !== 'win32') return exeName;
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidate = path.join(sysRoot, 'System32', exeName);
  return fs.existsSync(candidate) ? candidate : exeName;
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
 * Harden NTFS DACL on Windows to current user SID, SYSTEM (S-1-5-18),
 * and Administrators (S-1-5-32-544), removing inherited ACEs.
 */
export function hardenNtfsDaclSync(targetPath, { isDir = false, strict = true, fresh = false } = {}) {
  if (process.platform !== 'win32') {
    return { ok: true, skipped: true, reason: 'NON_WIN32' };
  }
  const absPath = path.resolve(String(targetPath || ''));
  try {
    const lst = fs.lstatSync(absPath);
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

/**
 * Inspect NTFS DACL entries for a path via icacls output.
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
    entries.push({ raw: line, inherited: /\(I\)/i.test(line) });
  }
  return {
    ok: true,
    skipped: false,
    path: absPath,
    inheritedCount: entries.filter((entry) => entry.inherited).length,
    entries,
    raw,
  };
}
