import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { scanSharedKbInboxSync } from './shared-kb-inbox.mjs';

const execFileAsync = promisify(execFile);

const SHARED_VAULT_ROLE = 'unified-kb-obsidian';
export const SHARED_VAULT_MANIFEST = '.kb-vault.json';
export const SHARED_KB_ALLOWED_STATUSES = Object.freeze(['accepted', 'reviewed']);
export const SHARED_KB_ALLOWED_CLASSIFICATIONS = Object.freeze(['portfolio-general', 'public', 'internal']);
const MAX_RECENT_SHARED_KBS = 8;

const CLOUD_SYNC_SEGMENTS = ['onedrive', 'dropbox', 'google drive', 'googledrive', 'icloud', 'yandexdisk', 'yandex.disk'];

function normalizePathSafe(p) {
  return path.resolve(String(p || '').trim());
}

function isUncPath(p) {
  const s = String(p || '').trim();
  return s.startsWith('\\\\') || s.startsWith('//');
}

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_CATALOG_BYTES = 25 * 1024 * 1024;

function readJsonSyncSafe(filePath, maxBytes = MAX_CATALOG_BYTES) {
  try {
    const st = fsSync.statSync(filePath);
    if (!st.isFile() || st.size > maxBytes) return null;
    const raw = fsSync.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeJsonAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (['EPERM', 'EBUSY', 'EACCES'].includes(err?.code) && attempt < 5) {
        await sleepMs(40 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try { await fs.unlink(tmpPath); } catch {}
  throw lastErr;
}

function normalizeVolumeSerial(raw) {
  return String(raw || '').replace(/-/g, '').trim().toUpperCase();
}

export function getWindowsVolumeIdentitySync(fullPath, { cache = null } = {}) {
  if (process.platform !== 'win32') return { volumeLabel: '', volumeSerial: '' };
  const parsedRoot = path.parse(fullPath).root;
  const drive = /^[A-Za-z]:\\/.test(parsedRoot) ? parsedRoot.slice(0, 2) : '';
  if (!drive) return { volumeLabel: '', volumeSerial: '' };
  if (cache && cache.has(drive)) return cache.get(drive);
  try {
    const pwshBin = fsSync.existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
      ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      : 'pwsh';
    const ps = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $d = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}'" -ErrorAction Stop; [pscustomobject]@{ label = [string]$d.VolumeName; serial = [string]$d.VolumeSerialNumber } | ConvertTo-Json -Compress`;
    const stdout = execFileSync(pwshBin, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ps], {
      timeout: 4000,
      windowsHide: true,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim());
    const result = {
      volumeLabel: String(parsed?.label || '').trim(),
      volumeSerial: normalizeVolumeSerial(parsed?.serial),
    };
    if (cache) cache.set(drive, result);
    return result;
  } catch {
    const fallback = { volumeLabel: '', volumeSerial: '' };
    if (cache) cache.set(drive, fallback);
    return fallback;
  }
}

async function getWindowsVolumeIdentity(fullPath) {
  if (process.platform !== 'win32') return { volumeLabel: '', volumeSerial: '' };
  const parsedRoot = path.parse(fullPath).root;
  const drive = /^[A-Za-z]:\\/.test(parsedRoot) ? parsedRoot.slice(0, 2) : '';
  if (!drive) return { volumeLabel: '', volumeSerial: '' };
  try {
    const pwshBin = fsSync.existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
      ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      : 'pwsh';
    const ps = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $d = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}'" -ErrorAction Stop; [pscustomobject]@{ label = [string]$d.VolumeName; serial = [string]$d.VolumeSerialNumber } | ConvertTo-Json -Compress`;
    const { stdout } = await execFileAsync(pwshBin, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ps], {
      timeout: 4000,
      windowsHide: true,
    });
    const parsed = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim());
    return {
      volumeLabel: String(parsed?.label || '').trim(),
      volumeSerial: normalizeVolumeSerial(parsed?.serial),
    };
  } catch {
    return { volumeLabel: '', volumeSerial: '' };
  }
}

function checkDirectoryWritable(dirPath) {
  try {
    fsSync.accessSync(dirPath, fsSync.constants.R_OK | fsSync.constants.W_OK);
    return 'read-write';
  } catch {
    try {
      fsSync.accessSync(dirPath, fsSync.constants.R_OK);
      return 'read-only';
    } catch {
      return 'unreadable';
    }
  }
}

function computePortableAnchor(fullPath, devFolderRoot = '', extra = {}) {
  const anchor = {
    relativePath: '',
    pathOnVolume: '',
    volumeLabel: String(extra.volumeLabel || '').trim(),
    volumeSerial: String(extra.volumeSerial || '').trim(),
    expectedProjectId: String(extra.expectedProjectId || '').trim(),
  };

  if (devFolderRoot) {
    try {
      const devRes = path.resolve(devFolderRoot);
      const rel = path.relative(devRes, fullPath);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        anchor.relativePath = rel.split(path.sep).join('/');
      }
    } catch {}
  }

  const parsedRoot = path.parse(fullPath).root;
  if (parsedRoot && fullPath.startsWith(parsedRoot)) {
    anchor.pathOnVolume = fullPath.slice(parsedRoot.length).split(path.sep).join('/');
  }
  return anchor;
}

function countDirFilesSync(dirPath, extFilter) {
  try {
    const entries = fsSync.readdirSync(dirPath, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && (!extFilter || e.name.toLowerCase().endsWith(extFilter))).length;
  } catch {
    return 0;
  }
}

/**
 * Validates a candidate portable Shared KB vault folder strictly against `.kb-vault.json` and `knowledge/catalog.json`.
 */
export function inspectSharedKbVault(candidatePath, { expectedProjectId = '', devFolderRoot = '' } = {}) {
  const raw = String(candidatePath || '').trim();
  if (!raw) {
    return {
      ok: false,
      status: 'disconnected',
      reason: 'KB_ROOT_NOT_CONFIGURED',
      path: '',
      warnings: [],
      vault: null,
      anchor: null,
    };
  }

  const warnings = [];
  if (isUncPath(raw)) {
    warnings.push('UNC_NETWORK_PATH');
  }
  const lower = raw.toLowerCase();
  if (CLOUD_SYNC_SEGMENTS.some((seg) => lower.includes(seg))) {
    warnings.push('CLOUD_SYNC_FOLDER_RISK');
  }

  let fullPath = '';
  try {
    fullPath = normalizePathSafe(raw);
  } catch {
    return { ok: false, status: 'invalid', reason: 'INVALID_KB_PATH', path: raw, warnings, vault: null, anchor: null };
  }

  if (!fsSync.existsSync(fullPath)) {
    return {
      ok: false,
      status: 'disconnected',
      reason: 'CONFIGURED_KB_ROOT_MISSING',
      path: fullPath,
      warnings,
      vault: null,
      anchor: computePortableAnchor(fullPath, devFolderRoot, { expectedProjectId }),
    };
  }

  let stat;
  try {
    const lstat = fsSync.lstatSync(fullPath);
    if (lstat.isSymbolicLink()) warnings.push('SYMLINK_OR_JUNCTION_PATH');
    stat = fsSync.statSync(fullPath);
  } catch {
    return { ok: false, status: 'invalid', reason: 'KB_PATH_UNREADABLE', path: fullPath, warnings, vault: null, anchor: null };
  }
  if (!stat.isDirectory()) {
    return { ok: false, status: 'invalid', reason: 'KB_PATH_NOT_DIRECTORY', path: fullPath, warnings, vault: null, anchor: null };
  }

  const manifestPath = path.join(fullPath, SHARED_VAULT_MANIFEST);
  const manifest = readJsonSyncSafe(manifestPath, MAX_MANIFEST_BYTES);
  if (!manifest) {
    return {
      ok: false,
      status: 'invalid',
      reason: 'MISSING_VAULT_MANIFEST',
      path: fullPath,
      warnings,
      vault: null,
      anchor: null,
    };
  }

  const manifestSchema = manifest.schemaVersion;
  const vaultRole = String(manifest.vaultRole || '').trim();
  const projectId = String(manifest.projectId || '').trim();
  if (manifestSchema !== 1 || vaultRole !== SHARED_VAULT_ROLE || !projectId) {
    return {
      ok: false,
      status: 'invalid',
      reason: 'INVALID_VAULT_MANIFEST',
      path: fullPath,
      warnings,
      vault: { vaultRole, projectId, engineRepo: String(manifest.engineRepo || '') },
      anchor: null,
    };
  }

  const expected = String(expectedProjectId || '').trim();
  if (expected && projectId !== expected) {
    return {
      ok: false,
      status: 'vault_id_mismatch',
      reason: 'VAULT_PROJECT_ID_MISMATCH',
      path: fullPath,
      warnings,
      vault: { vaultRole, projectId, expectedProjectId: expected, engineRepo: String(manifest.engineRepo || '') },
      anchor: null,
    };
  }

  const catalogPath = path.join(fullPath, 'knowledge', 'catalog.json');
  const catalog = readJsonSyncSafe(catalogPath);
  if (!catalog || !Array.isArray(catalog.records)) {
    return {
      ok: false,
      status: 'invalid',
      reason: 'MISSING_VAULT_CATALOG',
      path: fullPath,
      warnings,
      vault: { vaultRole, projectId, engineRepo: String(manifest.engineRepo || '') },
      anchor: null,
    };
  }

  if (!Number.isInteger(catalog.schemaVersion) || (catalog.schemaVersion !== 1 && catalog.schemaVersion !== 2)) {
    return {
      ok: false,
      status: 'invalid',
      reason: 'UNSUPPORTED_VAULT_SCHEMA',
      path: fullPath,
      warnings,
      vault: { vaultRole, projectId, engineRepo: String(manifest.engineRepo || '') },
      anchor: null,
    };
  }

  const catalogProjectId = String(catalog.collectionId || catalog.projectId || '').trim();
  if (!catalogProjectId || catalogProjectId !== projectId) {
    return {
      ok: false,
      status: 'vault_id_mismatch',
      reason: 'CATALOG_PROJECT_ID_MISMATCH',
      path: fullPath,
      warnings,
      vault: { vaultRole, projectId, catalogProjectId, engineRepo: String(manifest.engineRepo || '') },
      anchor: null,
    };
  }

  const policyLockPath = path.join(fullPath, 'rules', 'policy-lock.json');
  const policyLockObj = readJsonSyncSafe(policyLockPath, MAX_MANIFEST_BYTES);
  const policyLockPresent = Boolean(policyLockObj);
  if (!policyLockPresent) warnings.push('MISSING_OR_INVALID_POLICY_LOCK');

  const rebindPs1 = path.join(fullPath, 'scripts', 'rebind-vault.ps1');
  let rebindScriptPresent = false;
  try {
    rebindScriptPresent = fsSync.existsSync(rebindPs1) && !fsSync.lstatSync(rebindPs1).isSymbolicLink();
  } catch {
    warnings.push('REBIND_SCRIPT_STAT_FAILED');
  }
  const accessMode = checkDirectoryWritable(fullPath);
  if (accessMode === 'unreadable') {
    return {
      ok: false,
      status: 'unreadable',
      reason: 'VAULT_UNREADABLE',
      path: fullPath,
      warnings: [...warnings, 'UNREADABLE_VAULT'],
      vault: { vaultRole, projectId, engineRepo: String(manifest.engineRepo || ''), accessMode },
      anchor: null,
    };
  }
  if (accessMode === 'read-only') warnings.push('READ_ONLY_VAULT');

  let inboxPendingCount = 0;
  try {
    inboxPendingCount = scanSharedKbInboxSync(fullPath).totalMatching;
  } catch {
    warnings.push('INBOX_SCAN_FAILED');
  }

  const vault = {
    vaultRole,
    projectId,
    engineRepo: String(manifest.engineRepo || ''),
    schemaVersion: Number(catalog.schemaVersion || 1),
    recordsCount: catalog.records.length,
    policyLockPresent,
    rebindScriptPresent,
    inboxPendingCount,
    accessMode,
  };

  return {
    ok: true,
    status: 'connected',
    reason: '',
    path: fullPath,
    warnings,
    vault,
    anchor: computePortableAnchor(fullPath, devFolderRoot, { expectedProjectId: projectId }),
  };
}

export function readWorkspaceRootsSync({ dataDir = '', pluginRoot = '' } = {}) {
  const target = dataDir ? path.join(dataDir, 'workspace-roots.json') : (pluginRoot ? path.join(pluginRoot, 'workspace-roots.json') : '');
  const runtimePath = pluginRoot ? path.join(pluginRoot, 'runtime-roots.json') : '';
  let targetCorrupt = false;
  let parseError = '';
  let fromData = null;
  if (target && fsSync.existsSync(target)) {
    try {
      const parsed = JSON.parse(fsSync.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fromData = parsed;
      else { targetCorrupt = true; parseError = 'WORKSPACE_ROOTS_NOT_OBJECT'; }
    } catch (err) {
      targetCorrupt = true;
      parseError = String(err?.message || 'WORKSPACE_ROOTS_PARSE_FAILED');
    }
  }
  const fromRuntime = !targetCorrupt && runtimePath ? readJsonSyncSafe(runtimePath) : null;
  return {
    filePath: target || runtimePath,
    data: fromData || fromRuntime || {},
    ...(targetCorrupt ? { corrupt: true, parseError } : {}),
  };
}

export function discoverCandidateSharedKbVaults({
  anchor = null,
  devFolderRoot = '',
  currentRoot = '',
  recent = [],
  driveLetters = null,
  volumeIdentityFn = undefined,
} = {}) {
  const seen = new Set();
  const candidates = [];
  const expectedProjectId = String(anchor?.expectedProjectId || '').trim();
  const expectedSerial = normalizeVolumeSerial(anchor?.volumeSerial);
  const expectedLabel = String(anchor?.volumeLabel || '').trim().toLowerCase();
  const normalizedCurrent = currentRoot ? normalizePathSafe(currentRoot).toLowerCase() : '';
  const volumeCache = new Map();
  const effectiveVolumeIdentityFn = volumeIdentityFn === undefined
    ? (p) => getWindowsVolumeIdentitySync(p, { cache: volumeCache })
    : volumeIdentityFn;

  const tryCandidate = (candPath, source) => {
    if (!candPath) return;
    let resolved;
    try {
      resolved = normalizePathSafe(candPath);
      const key = resolved.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      if (normalizedCurrent && key === normalizedCurrent) return;
      if (!fsSync.existsSync(path.join(resolved, SHARED_VAULT_MANIFEST))) return;
      const inspected = inspectSharedKbVault(resolved, { expectedProjectId, devFolderRoot });
      if (!inspected.ok) return;
      let volumeMatched = null;
      if ((expectedSerial || expectedLabel) && typeof effectiveVolumeIdentityFn === 'function') {
        const vol = effectiveVolumeIdentityFn(inspected.path) || {};
        const serialMatch = !expectedSerial || normalizeVolumeSerial(vol.volumeSerial) === expectedSerial;
        const labelMatch = !expectedLabel || String(vol.volumeLabel || '').trim().toLowerCase() === expectedLabel;
        volumeMatched = serialMatch && labelMatch;
        if (source === 'volume_path_match' && !volumeMatched) return;
      }
      candidates.push({
        path: inspected.path,
        source,
        projectId: inspected.vault.projectId,
        recordsCount: inspected.vault.recordsCount,
        schemaVersion: inspected.vault.schemaVersion,
        accessMode: inspected.vault.accessMode,
        ...(volumeMatched !== null ? { volumeMatched } : {}),
      });
    } catch {
      // A3-034: One unreadable/offline drive must never abort discovery across remaining drives.
    }
  };

  if (anchor?.relativePath && devFolderRoot && !String(anchor.relativePath).startsWith('..')) {
    tryCandidate(path.join(devFolderRoot, anchor.relativePath), 'relative_anchor');
  }
  for (const item of Array.isArray(recent) ? recent : []) {
    tryCandidate(item?.path, 'recent');
  }
  if (anchor?.pathOnVolume && process.platform === 'win32') {
    const letters = Array.isArray(driveLetters)
      ? driveLetters
      : 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    for (const letter of letters) {
      const drv = `${letter}:\\`;
      try {
        if (fsSync.existsSync(drv)) {
          tryCandidate(path.join(drv, anchor.pathOnVolume), 'volume_path_match');
        }
      } catch {
        // Skip offline or inaccessible volume
      }
    }
  }
  return candidates;
}

export async function saveSharedKbBinding({
  dataDir = '',
  pluginRoot = '',
  targetPath,
  expectedProjectId = '',
  allowProjectSwitch = true,
  devFolderRoot = '',
  preserveExistingRoots = {},
} = {}) {
  const effectiveExpected = allowProjectSwitch ? '' : expectedProjectId;
  const inspected = inspectSharedKbVault(targetPath, { expectedProjectId: effectiveExpected, devFolderRoot });
  if (!inspected.ok) {
    return inspected;
  }

  const vol = await getWindowsVolumeIdentity(inspected.path);
  const anchor = {
    ...inspected.anchor,
    volumeLabel: vol.volumeLabel || inspected.anchor.volumeLabel,
    volumeSerial: vol.volumeSerial || inspected.anchor.volumeSerial,
  };

  const targetDir = dataDir || pluginRoot;
  if (!targetDir) {
    throw new Error('WORKSPACE_ROOTS_DIR_REQUIRED');
  }
  const filePath = path.join(targetDir, 'workspace-roots.json');
  const existingRes = readWorkspaceRootsSync({ dataDir, pluginRoot });
  if (existingRes.corrupt) {
    return {
      ok: false,
      status: 'corrupt_roots',
      reason: 'WORKSPACE_ROOTS_CORRUPT',
      parseError: existingRes.parseError,
      path: existingRes.filePath,
      warnings: ['WORKSPACE_ROOTS_CORRUPT'],
      vault: inspected.vault,
      anchor,
    };
  }
  const existing = existingRes.data || {};
  const prevRecent = Array.isArray(existing.recentSharedKbs) ? existing.recentSharedKbs : [];
  const nextEntry = {
    path: inspected.path,
    projectId: inspected.vault.projectId,
    recordsCount: inspected.vault.recordsCount,
    volumeLabel: anchor.volumeLabel,
    volumeSerial: anchor.volumeSerial,
    connectedAtUtc: new Date().toISOString(),
  };
  const recentSharedKbs = [
    nextEntry,
    ...prevRecent.filter((r) => String(r?.path || '').toLowerCase() !== inspected.path.toLowerCase()),
  ].slice(0, MAX_RECENT_SHARED_KBS);

  const merged = {
    ...existing,
    schemaVersion: 1,
    hubRoot: existing.hubRoot || preserveExistingRoots.hubRoot || '',
    v2Root: existing.v2Root || preserveExistingRoots.v2Root || '',
    devFolderRoot: existing.devFolderRoot || preserveExistingRoots.devFolderRoot || devFolderRoot || '',
    kbRoot: inspected.path,
    sharedKbAnchor: anchor,
    recentSharedKbs,
    updatedAtUtc: new Date().toISOString(),
  };
  await writeJsonAtomic(filePath, merged);
  return {
    ...inspected,
    anchor,
    envOverrideActive: Boolean(String(process.env.DF_CONTROL_KB_ROOT || '').trim()),
    switchedProjectId: Boolean(expectedProjectId && expectedProjectId !== inspected.vault.projectId),
    savedTo: filePath,
    recentSharedKbs,
  };
}

export async function clearSharedKbBinding({ dataDir = '', pluginRoot = '' } = {}) {
  const targetDir = dataDir || pluginRoot;
  if (!targetDir) throw new Error('WORKSPACE_ROOTS_DIR_REQUIRED');
  const filePath = path.join(targetDir, 'workspace-roots.json');
  const existingRes = readWorkspaceRootsSync({ dataDir, pluginRoot });
  if (existingRes.corrupt) {
    return {
      ok: false,
      status: 'corrupt_roots',
      reason: 'WORKSPACE_ROOTS_CORRUPT',
      parseError: existingRes.parseError,
      path: existingRes.filePath,
      warnings: ['WORKSPACE_ROOTS_CORRUPT'],
      vault: null,
      anchor: null,
    };
  }
  const existing = existingRes.data || {};
  const merged = {
    ...existing,
    schemaVersion: 1,
    kbRoot: '',
    sharedKbAnchor: existing.sharedKbAnchor || null,
    recentSharedKbs: Array.isArray(existing.recentSharedKbs) ? existing.recentSharedKbs : [],
    updatedAtUtc: new Date().toISOString(),
  };
  await writeJsonAtomic(filePath, merged);
  return { ok: true, status: 'disconnected', reason: 'KB_ROOT_NOT_CONFIGURED', savedTo: filePath, recentSharedKbs: merged.recentSharedKbs };
}

export async function pickFolderNativeWindows(initialPath = '') {
  if (process.platform !== 'win32') {
    return { ok: false, canceled: false, path: '', reason: 'NATIVE_PICKER_WINDOWS_ONLY' };
  }
  const safeInit = String(initialPath || '').trim();
  const script = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dlg.Description = "Выберите папку общей Базы знаний (.kb-vault.json)"',
    '$dlg.UseDescriptionForTitle = $true',
    '$dlg.ShowNewFolderButton = $false',
    safeInit && fsSync.existsSync(safeInit) ? '$dlg.SelectedPath = $env:DF_KB_PICKER_INIT' : '',
    '$r = $dlg.ShowDialog()',
    'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }',
  ].filter(Boolean).join('; ');
  try {
    const pwshBin = fsSync.existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
      ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      : 'pwsh';
    const { stdout } = await execFileAsync(pwshBin, ['-NoLogo', '-NoProfile', '-STA', '-Command', script], {
      timeout: 120000,
      windowsHide: false,
      env: { ...process.env, DF_KB_PICKER_INIT: safeInit },
    });
    const picked = String(stdout || '').trim();
    if (!picked) return { ok: true, canceled: true, path: '' };
    return { ok: true, canceled: false, path: picked };
  } catch (err) {
    return { ok: false, canceled: false, path: '', reason: err?.message || 'NATIVE_PICKER_FAILED' };
  }
}
