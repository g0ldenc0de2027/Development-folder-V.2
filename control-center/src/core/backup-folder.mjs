import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolvePwshExecutable } from './process-supervisor.mjs';

const execFileAsync = promisify(execFile);

const MAX_RECENT_BACKUP_DIRS = 10;
const MAX_PROJECT_OVERRIDES = 64;
const LOW_DISK_BYTES = 10 * 1024 * 1024 * 1024;
const CRIT_DISK_BYTES = 2 * 1024 * 1024 * 1024;
const CLOUD_SYNC_SEGMENTS = Object.freeze([
  'onedrive',
  'dropbox',
  'google drive',
  'googledrive',
  'icloud',
  'yandexdisk',
  'yandex.disk',
]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AUTOPILOT_ASSIGN_RE = /^\$backupsDir\s*=\s*(?:'([^']*)'|"([^"]*)")/m;

function isUncPath(p) {
  const s = String(p || '').trim();
  if (/^\\\\\?\\[A-Za-z]:[\\/]/.test(s)) return false; // local extended-length path
  if (/^\\\\[.?]\\/.test(s)) return true; // device/namespace path blocked for backup destination
  return s.startsWith('\\\\') || (process.platform === 'win32' && s.startsWith('//'));
}

function normalizeDriveKey(p) {
  const m = /^([A-Za-z]):/.exec(String(p || '').trim());
  return m ? `${m[1].toUpperCase()}:\\` : '';
}

function isSameOrInside(candidate, rootDir) {
  if (!candidate || !rootDir) return false;
  const a = path.resolve(candidate);
  const b = path.resolve(rootDir);
  const rel = process.platform === 'win32'
    ? path.relative(b.toLowerCase(), a.toLowerCase())
    : path.relative(b, a);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function hasReparsePointInAncestry(targetPath) {
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 64; i += 1) {
    try {
      const lst = fsSync.lstatSync(cur);
      if (lst.isSymbolicLink()) return true;
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        // Unable to inspect deeper non-existent path; continue upward safely
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function findDeepestExistingAncestor(targetPath) {
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 64; i += 1) {
    try {
      fsSync.statSync(cur);
      return cur;
    } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) return '';
    cur = parent;
  }
  return '';
}

function hasGitInAncestry(targetPath) {
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 64; i += 1) {
    const gitEntry = path.join(cur, '.git');
    try {
      fsSync.lstatSync(gitEntry);
      return true;
    } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function readDiskStats(existingDir) {
  if (!existingDir || typeof fsSync.statfsSync !== 'function') {
    return { freeBytes: null, totalBytes: null, freeGb: null, totalGb: null };
  }
  try {
    const st = fsSync.statfsSync(existingDir);
    const bsize = Number(st.bsize);
    const freeBytes = Number(st.bavail) * bsize;
    const totalBytes = Number(st.blocks) * bsize;
    if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes) || totalBytes <= 0) {
      return { freeBytes: null, totalBytes: null, freeGb: null, totalGb: null };
    }
    return {
      freeBytes,
      totalBytes,
      freeGb: Math.round((freeBytes / (1024 ** 3)) * 10) / 10,
      totalGb: Math.round((totalBytes / (1024 ** 3)) * 10) / 10,
    };
  } catch {
    return { freeBytes: null, totalBytes: null, freeGb: null, totalGb: null };
  }
}

export function normalizeBackupSettings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const globalDir = typeof src.globalDir === 'string' ? src.globalDir.trim().slice(0, 1024) : '';
  const useProjectSubfolders = src.useProjectSubfolders === undefined ? true : Boolean(src.useProjectSubfolders);

  const overrides = Object.create(null);
  if (src.projectOverrides && typeof src.projectOverrides === 'object' && !Array.isArray(src.projectOverrides)) {
    let count = 0;
    for (const [k, v] of Object.entries(src.projectOverrides)) {
      if (count >= MAX_PROJECT_OVERRIDES) break;
      const key = String(k || '').trim().toLowerCase().slice(0, 160);
      const val = typeof v === 'string' ? v.trim().slice(0, 1024) : '';
      if (!key || FORBIDDEN_KEYS.has(key) || !val) continue;
      overrides[key] = val;
      count += 1;
    }
  }

  const recentDirs = [];
  const seen = new Set();
  if (Array.isArray(src.recentDirs)) {
    for (const item of src.recentDirs) {
      const p = typeof item?.path === 'string'
        ? item.path.trim().slice(0, 1024)
        : (typeof item === 'string' ? item.trim().slice(0, 1024) : '');
      if (!p) continue;
      const dedupeKey = p.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      recentDirs.push({
        path: p,
        label: typeof item?.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 120) : path.basename(p) || p,
        updatedAtUtc: typeof item?.updatedAtUtc === 'string' ? item.updatedAtUtc.slice(0, 40) : '',
      });
      if (recentDirs.length >= MAX_RECENT_BACKUP_DIRS) break;
    }
  }

  return {
    globalDir,
    useProjectSubfolders,
    projectOverrides: { ...overrides },
    recentDirs,
  };
}

export function sanitizeProjectBackupSlug(targetId = '', targetPath = '') {
  const raw = String(targetId || '').trim() || path.basename(String(targetPath || '').trim());
  const cleaned = raw
    .replace(/^(proj|v2:wt|v2):/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'project';
  return cleaned;
}

export function resolveEffectiveBackupDir({ roots = {}, backupSettings = {}, targetId = 'v2:main', targetPath = '' } = {}) {
  const settings = normalizeBackupSettings(backupSettings);
  const targetKey = String(targetId || 'v2:main').trim().toLowerCase();
  const overridePath = targetKey && Object.hasOwn(settings.projectOverrides, targetKey)
    ? settings.projectOverrides[targetKey]
    : '';
  if (overridePath) {
    return {
      dir: path.resolve(overridePath),
      baseDir: path.resolve(overridePath),
      subfolder: '',
      source: 'project_override',
    };
  }

  const defaultDir = roots?.devFolderRoot ? path.join(roots.devFolderRoot, 'Backups') : '';
  const configuredBase = settings.globalDir || (roots?.backupsDir ? String(roots.backupsDir).trim() : '');
  const baseDir = configuredBase ? path.resolve(configuredBase) : (defaultDir ? path.resolve(defaultDir) : '');
  if (!baseDir) {
    return { dir: '', baseDir: '', subfolder: '', source: 'unconfigured' };
  }

  const isCustomGlobal = Boolean(configuredBase);
  if (settings.useProjectSubfolders && targetKey && targetKey !== 'v2:main') {
    const slug = sanitizeProjectBackupSlug(targetId, targetPath);
    return {
      dir: path.join(baseDir, slug),
      baseDir,
      subfolder: slug,
      source: isCustomGlobal ? 'global_subfolder' : 'default_subfolder',
    };
  }

  return {
    dir: baseDir,
    baseDir,
    subfolder: '',
    source: isCustomGlobal ? 'global' : 'default',
  };
}

export function inspectBackupFolder(rawPath, { projectPaths = [], devFolderRoot = '', v2Root = '' } = {}) {
  const raw = String(rawPath || '').trim();
  const base = {
    ok: false,
    errorCode: '',
    path: raw,
    exists: false,
    creatable: false,
    archiveCount: 0,
    hasAutopilotLog: false,
    hasSigningKeys: false,
    freeBytes: null,
    totalBytes: null,
    freeGb: null,
    totalGb: null,
    volumeRoot: '',
    warnings: [],
  };

  if (!raw) return { ...base, errorCode: 'EMPTY_BACKUP_PATH' };
  if (raw.includes('\0')) return { ...base, errorCode: 'INVALID_BACKUP_PATH' };
  if (isUncPath(raw)) return { ...base, errorCode: 'UNC_NETWORK_PATH' };

  let fullPath = '';
  try {
    fullPath = path.resolve(raw);
  } catch {
    return { ...base, errorCode: 'INVALID_BACKUP_PATH' };
  }
  const volumeRoot = normalizeDriveKey(fullPath) || path.parse(fullPath).root || '';

  if (hasReparsePointInAncestry(fullPath)) {
    return { ...base, path: fullPath, volumeRoot, errorCode: 'SYMLINK_OR_JUNCTION_PATH' };
  }

  let exists = false;
  let creatable = false;
  try {
    const st = fsSync.statSync(fullPath);
    if (!st.isDirectory()) {
      return { ...base, path: fullPath, volumeRoot, exists: true, errorCode: 'PATH_NOT_DIRECTORY' };
    }
    exists = true;
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
      return { ...base, path: fullPath, volumeRoot, errorCode: 'INVALID_BACKUP_PATH' };
    }
  }

  if (v2Root && isSameOrInside(fullPath, v2Root)) {
    return { ...base, path: fullPath, volumeRoot, exists, errorCode: 'BACKUP_DIR_INSIDE_REPO' };
  }
  for (const projPath of projectPaths) {
    if (projPath && isSameOrInside(fullPath, projPath)) {
      return { ...base, path: fullPath, volumeRoot, exists, errorCode: 'BACKUP_DIR_INSIDE_PROJECT' };
    }
  }
  if (hasGitInAncestry(fullPath)) {
    return { ...base, path: fullPath, volumeRoot, exists, errorCode: 'BACKUP_DIR_INSIDE_REPO' };
  }

  const warnings = [];
  const ancestor = exists ? fullPath : findDeepestExistingAncestor(fullPath);
  if (!exists) {
    if (ancestor) {
      try {
        const ast = fsSync.statSync(ancestor);
        if (ast.isDirectory()) {
          creatable = true;
          warnings.push('DIR_WILL_BE_CREATED');
        }
      } catch {}
    }
    if (!creatable) {
      return { ...base, path: fullPath, volumeRoot, errorCode: 'PARENT_VOLUME_UNAVAILABLE' };
    }
  }

  const lower = fullPath.toLowerCase();
  if (CLOUD_SYNC_SEGMENTS.some((seg) => lower.includes(seg))) {
    warnings.push('CLOUD_SYNC_FOLDER_RISK');
  }

  const refPath = v2Root || devFolderRoot || projectPaths[0] || '';
  const targetDrive = normalizeDriveKey(fullPath);
  const refDrive = normalizeDriveKey(refPath);
  if (targetDrive && refDrive && targetDrive === refDrive) {
    warnings.push('SAME_VOLUME_AS_PROJECT');
  }

  const disk = readDiskStats(ancestor || fullPath);
  if (disk.freeBytes !== null) {
    if (disk.freeBytes < CRIT_DISK_BYTES) warnings.push('CRITICAL_DISK_SPACE');
    else if (disk.freeBytes < LOW_DISK_BYTES) warnings.push('LOW_DISK_SPACE');
  }

  let archiveCount = 0;
  let hasAutopilotLog = false;
  let hasSigningKeys = false;
  if (exists) {
    try {
      const entries = fsSync.readdirSync(fullPath, { withFileTypes: true });
      archiveCount = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.zip')).length;
    } catch {}
    hasAutopilotLog = fsSync.existsSync(path.join(fullPath, 'autopilot-last-run.json'));
    try {
      hasSigningKeys = fsSync.statSync(path.join(fullPath, 'keys')).isDirectory();
    } catch {}
  }

  return {
    ok: true,
    errorCode: '',
    path: fullPath,
    exists,
    creatable,
    archiveCount,
    hasAutopilotLog,
    hasSigningKeys,
    ...disk,
    volumeRoot,
    warnings,
  };
}

export async function pickBackupFolderNativeWindows(initialPath = '') {
  if (process.platform !== 'win32') {
    return { ok: false, canceled: false, path: '', reason: 'NATIVE_PICKER_WINDOWS_ONLY' };
  }
  const safeInit = String(initialPath || '').trim();
  const script = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dlg.Description = "Выберите или создайте папку для бэкапов"',
    '$dlg.UseDescriptionForTitle = $true',
    '$dlg.ShowNewFolderButton = $true',
    safeInit && fsSync.existsSync(safeInit) ? '$dlg.SelectedPath = $env:DF_BAK_PICKER_INIT' : '',
    '$r = $dlg.ShowDialog()',
    'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }',
  ].filter(Boolean).join('; ');
  try {
    const pwshBin = resolvePwshExecutable();
    const { stdout } = await execFileAsync(pwshBin, ['-NoLogo', '-NoProfile', '-STA', '-Command', script], {
      timeout: 120000,
      windowsHide: false,
      env: { ...process.env, DF_BAK_PICKER_INIT: safeInit },
    });
    const picked = String(stdout || '').trim();
    if (!picked) return { ok: true, canceled: true, path: '' };
    return { ok: true, canceled: false, path: picked };
  } catch (err) {
    return { ok: false, canceled: false, path: '', reason: err?.message || 'NATIVE_PICKER_FAILED' };
  }
}

export async function writeBackupsDirToWorkspaceRoots(roots = {}, globalDir = '', { writeJsonAtomic, readJsonSafe } = {}) {
  const targetDir = roots?.dataDir || roots?.pluginRoot || '';
  if (!targetDir) return { ok: false, reason: 'DATA_DIR_NOT_CONFIGURED' };
  const filePath = path.join(targetDir, 'workspace-roots.json');
  const existing = readJsonSafe ? await readJsonSafe(filePath, {}) : {};
  const next = { ...(existing && typeof existing === 'object' ? existing : {}) };
  const clean = String(globalDir || '').trim();
  if (clean) next.backupsDir = path.resolve(clean);
  else delete next.backupsDir;
  if (writeJsonAtomic) {
    await writeJsonAtomic(filePath, next);
  } else {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  }
  return { ok: true, filePath, backupsDir: next.backupsDir || '' };
}

function resolveAutopilotScriptPath(roots = {}, overridePath = '') {
  if (overridePath) return path.resolve(overridePath);
  if (!roots?.devFolderRoot) return '';
  return path.join(roots.devFolderRoot, 'Backups', 'studio-autopilot.ps1');
}

export function inspectAutopilotSync(roots = {}, effectiveGlobalDir = '', { scriptPath = '' } = {}) {
  const resolvedScript = resolveAutopilotScriptPath(roots, scriptPath);
  const targetDir = effectiveGlobalDir ? path.resolve(effectiveGlobalDir) : '';
  if (!resolvedScript || !fsSync.existsSync(resolvedScript)) {
    return { found: false, scriptPath: resolvedScript, currentScriptDir: '', targetDir, inSync: false };
  }
  try {
    const raw = fsSync.readFileSync(resolvedScript, 'utf8');
    const match = AUTOPILOT_ASSIGN_RE.exec(raw);
    const currentScriptDir = String(match?.[1] ?? match?.[2] ?? '').trim();
    const inSync = Boolean(
      targetDir
      && currentScriptDir
      && path.resolve(currentScriptDir).toLowerCase() === targetDir.toLowerCase(),
    );
    return { found: true, scriptPath: resolvedScript, currentScriptDir, targetDir, inSync };
  } catch {
    return { found: true, scriptPath: resolvedScript, currentScriptDir: '', targetDir, inSync: false };
  }
}

export async function syncAutopilotBackupsDir(roots = {}, effectiveGlobalDir = '', { scriptPath = '' } = {}) {
  const info = inspectAutopilotSync(roots, effectiveGlobalDir, { scriptPath });
  if (!info.found) return { ok: false, errorCode: 'AUTOPILOT_SCRIPT_NOT_FOUND', ...info };
  if (!info.targetDir) return { ok: false, errorCode: 'TARGET_BACKUPS_DIR_EMPTY', ...info };

  const raw = await fs.readFile(info.scriptPath, 'utf8');
  if (!AUTOPILOT_ASSIGN_RE.test(raw)) {
    return { ok: false, errorCode: 'AUTOPILOT_BACKUPS_DIR_LINE_NOT_FOUND', ...info };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${info.scriptPath}.${stamp}.bak`;
  await fs.copyFile(info.scriptPath, backupPath);

  const escapedSingle = info.targetDir.replace(/'/g, "''");
  const updated = raw.replace(
    AUTOPILOT_ASSIGN_RE,
    () => `$backupsDir = '${escapedSingle}'`,
  );
  await fs.writeFile(info.scriptPath, updated, 'utf8');
  return {
    ok: true,
    scriptPath: info.scriptPath,
    backupCopyPath: backupPath,
    previousDir: info.currentScriptDir,
    targetDir: info.targetDir,
    inSync: true,
  };
}

/**
 * Enforces safe uninstall ordering: BACKUP_WORKSPACE -> VERIFY_BACKUP_DIGEST -> PURGE_VOLUME.
 * Refuses symlink/reparse overwrite on backupDir and blocks purge prior to verified backup (IMP-0245).
 */
export function planBackupBeforePurgeUninstall({
  workspaceDir = '',
  backupDir = '',
  volumeDir = '',
  backupDigestVerified = false,
} = {}) {
  if (!workspaceDir || !backupDir || !volumeDir) {
    return { ok: false, code: 'UNINSTALL_PATHS_REQUIRED', phases: [] };
  }
  if (hasReparsePointInAncestry(backupDir)) {
    return { ok: false, code: 'BACKUP_SYMLINK_OVERWRITE_BLOCKED', phases: [] };
  }
  if (isSameOrInside(backupDir, volumeDir) || isSameOrInside(backupDir, workspaceDir)) {
    return { ok: false, code: 'BACKUP_INSIDE_PURGE_VOLUME_BLOCKED', phases: [] };
  }
  try {
    const lst = fsSync.lstatSync(backupDir);
    if (lst.isSymbolicLink()) {
      return { ok: false, code: 'BACKUP_SYMLINK_OVERWRITE_BLOCKED', phases: [] };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
      return { ok: false, code: 'BACKUP_PATH_UNVERIFIED', phases: [] };
    }
  }
  return {
    ok: true,
    code: 'OK',
    phases: Object.freeze(['BACKUP_WORKSPACE', 'VERIFY_BACKUP_DIGEST', 'PURGE_VOLUME']),
    canPurgeNow: backupDigestVerified === true,
    blockedReason: backupDigestVerified === true ? null : 'BACKUP_DIGEST_NOT_VERIFIED',
  };
}

/**
 * Atomically writes a `.env` file with strict 0o600 mode, fsync, and symlink refusal (IMP-0245).
 */
export function writeEnvFileAtomic0600(filePath, envContent) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('ENV_PATH_REQUIRED');
  }
  if (hasReparsePointInAncestry(filePath)) {
    const err = new Error('ENV_SYMLINK_BLOCKED');
    err.code = 'ENV_SYMLINK_BLOCKED';
    throw err;
  }
  try {
    if (fsSync.lstatSync(filePath).isSymbolicLink()) {
      const err = new Error('ENV_SYMLINK_BLOCKED');
      err.code = 'ENV_SYMLINK_BLOCKED';
      throw err;
    }
  } catch (err) {
    if (err?.code === 'ENV_SYMLINK_BLOCKED') throw err;
    if (err?.code !== 'ENOENT') throw err;
  }
  fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const noFollow = typeof fsSync.constants?.O_NOFOLLOW === 'number' ? fsSync.constants.O_NOFOLLOW : 0;
  const fd = fsSync.openSync(tmpPath, fsSync.constants.O_WRONLY | fsSync.constants.O_CREAT | fsSync.constants.O_EXCL | noFollow, 0o600);
  try {
    try {
      fsSync.writeFileSync(fd, String(envContent ?? ''), 'utf8');
      fsSync.fsyncSync(fd);
    } finally {
      fsSync.closeSync(fd);
    }
    if (hasReparsePointInAncestry(filePath)) {
      const err = new Error('ENV_SYMLINK_BLOCKED');
      err.code = 'ENV_SYMLINK_BLOCKED';
      throw err;
    }
    fsSync.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fsSync.unlinkSync(tmpPath); } catch { /* ignore cleanup failure */ }
    throw err;
  }
  return {
    ok: true,
    filePath,
    mode: '0600',
    aclNote: process.platform === 'win32' ? 'WINDOWS_POSIX_MODE_LIMITED' : 'POSIX_0600',
  };
}
