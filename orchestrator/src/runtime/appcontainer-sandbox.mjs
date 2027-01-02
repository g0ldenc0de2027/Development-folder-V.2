import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ArbiterError } from '../ledger/db.mjs';
import { buildHygieneEnv, normalizeWindowsPath } from './job-object.mjs';

const execFileAsync = promisify(execFile);
const WIN32_APPCONTAINER_RUNNER_PS1 = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'win32',
  'win32-appcontainer-runner.ps1',
);

export const APPCONTAINER_ENV_ALLOWLIST = Object.freeze([
  'SystemRoot',
  'WINDIR',
  'ComSpec',
  'PATH',
  'PATHEXT',
  'SystemDrive',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'ProgramData',
  'OS',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'LOCALAPPDATA', // Required by Win32 AppContainer CreateProcessW to resolve package directory (else error 203).
  'TEMP',
  'TMP',
]);

const APPCONTAINER_ALLOWLIST_CANON = new Set(APPCONTAINER_ENV_ALLOWLIST.map((k) => k.toLowerCase()));
const APPCONTAINER_IMMUTABLE_OS_KEYS = new Set([
  'path',
  'comspec',
  'systemroot',
  'windir',
  'localappdata',
  'pathext',
  'systemdrive',
]);
const APPCONTAINER_BLOCKED_EXTRA_KEYS = new Set([
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'NODE_OPTIONS',
]);

/**
 * Builds a minimal, strict allowlist child environment for AppContainer execution.
 * Host secrets (tokens, API keys, DB URLs, internal DF_APPC_ / DF_JOB_ vars) are never inherited.
 * Extra keys must belong to APPCONTAINER_ALLOWLIST_CANON (or explicit allowedExtraKeys) and cannot override critical OS keys.
 */
export function buildAppContainerEnv(baseEnv = process.env, extraEnv = {}, { allowedExtraKeys = null } = {}) {
  const isWin = process.platform === 'win32';
  const clean = {};
  const keyMap = new Map();
  const extraAllowedCanon = new Set(
    Array.isArray(allowedExtraKeys)
      ? allowedExtraKeys.map((k) => String(k || '').toLowerCase()).filter(Boolean)
      : [],
  );
  const isBlockedKey = (k) => {
    const upper = k.toUpperCase();
    return upper.startsWith('DF_APPC_') || upper.startsWith('DF_JOB_') || APPCONTAINER_BLOCKED_EXTRA_KEYS.has(upper);
  };
  const setEnv = (k, v) => {
    if (!k || k.includes('=') || k.includes('\0')) return;
    const strVal = String(v);
    if (strVal.includes('\0')) return;
    const canon = isWin ? k.toLowerCase() : k;
    const prevKey = keyMap.get(canon);
    if (prevKey && prevKey !== k) delete clean[prevKey];
    keyMap.set(canon, k);
    clean[k] = strVal;
  };
  const delEnv = (k) => {
    const canon = isWin ? k.toLowerCase() : k;
    const prevKey = keyMap.get(canon);
    if (prevKey) {
      delete clean[prevKey];
      keyMap.delete(canon);
    }
    delete clean[k];
  };

  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (v === undefined || v === null) continue;
    if (!APPCONTAINER_ALLOWLIST_CANON.has(k.toLowerCase())) continue;
    if (isBlockedKey(k)) continue;
    setEnv(k, v);
  }

  for (const [k, v] of Object.entries(extraEnv || {})) {
    const lk = k.toLowerCase();
    if (isBlockedKey(k)) continue;
    if (v === undefined || v === null) {
      if (!APPCONTAINER_IMMUTABLE_OS_KEYS.has(lk)) delEnv(k);
      continue;
    }
    if (APPCONTAINER_IMMUTABLE_OS_KEYS.has(lk)) continue;
    if (!APPCONTAINER_ALLOWLIST_CANON.has(lk) && !extraAllowedCanon.has(lk)) continue;
    setEnv(k, v);
  }

  setEnv('NoDefaultCurrentDirectoryInExePath', '1');
  setEnv('GIT_TERMINAL_PROMPT', '0');

  if (isWin) {
    const pathKey = keyMap.get('path');
    if (pathKey && clean[pathKey]) {
      clean[pathKey] = normalizeWindowsPath(clean[pathKey]);
    }
  }
  return clean;
}

export const APPCONTAINER_CAPABILITY_KEYS = Object.freeze([
  'workspaceRead',
  'workspaceWrite',
  'networkInternet',
  'networkLoopback',
  'processSpawn',
]);

const CAPABILITY_SIDS = Object.freeze({
  networkInternet: 'S-1-15-3-1', // internetClient
  // Z2-007: Do NOT map networkLoopback to S-1-15-3-3 (privateNetworkClientServer grants LAN access).
});

const DEFAULT_DENY_CAPS = Object.freeze({
  workspaceRead: false,
  workspaceWrite: false,
  networkInternet: false,
  networkLoopback: false,
  processSpawn: false,
});

function resolveSystem32Binary(exeName) {
  if (process.platform !== 'win32') return exeName;
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidate = path.join(sysRoot, 'System32', exeName);
  return fs.existsSync(candidate) ? candidate : exeName;
}

export function resolveTrustedPwshExe() {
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
      if (path.isAbsolute(cand) && fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    } catch {}
  }
  throw new ArbiterError('ERR_PWSH_NOT_FOUND', 500, 'Verified pwsh.exe executable not found under Program Files.');
}

function normalizeCapMap(input) {
  const out = { ...DEFAULT_DENY_CAPS };
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const key of APPCONTAINER_CAPABILITY_KEYS) {
      out[key] = input[key] === true;
    }
  }
  return out;
}

/**
 * Computes the strict intersection (default-deny for unknown keys) of two capability sets.
 * Clean-room adaptation of can1357/isobox capability algebra.
 */
export function intersectCapabilities(a = {}, b = {}) {
  const left = normalizeCapMap(a);
  const right = normalizeCapMap(b);
  const out = {};
  for (const key of APPCONTAINER_CAPABILITY_KEYS) {
    out[key] = Boolean(left[key] && right[key]);
  }
  return Object.freeze(out);
}

/**
 * Computes the union (default-deny for unknown keys) of two capability sets.
 */
export function unionCapabilities(a = {}, b = {}) {
  const left = normalizeCapMap(a);
  const right = normalizeCapMap(b);
  const out = {};
  for (const key of APPCONTAINER_CAPABILITY_KEYS) {
    out[key] = Boolean(left[key] || right[key]);
  }
  return Object.freeze(out);
}

const PERMISSION_CEILINGS = Object.freeze({
  P0: Object.freeze({
    workspaceRead: true,
    workspaceWrite: false,
    networkInternet: false,
    networkLoopback: false,
    processSpawn: true,
  }),
  P1: Object.freeze({
    workspaceRead: true,
    workspaceWrite: true,
    networkInternet: false,
    networkLoopback: false,
    processSpawn: true,
  }),
  P2: Object.freeze({
    workspaceRead: true,
    workspaceWrite: true,
    networkInternet: false,
    networkLoopback: true,
    processSpawn: true,
  }),
  P3: Object.freeze({
    workspaceRead: true,
    workspaceWrite: true,
    networkInternet: true,
    networkLoopback: true,
    processSpawn: true,
  }),
});

/**
 * Resolves effective AppContainer capabilities by intersecting requested capabilities
 * with both caller policy and permission-level ceiling.
 * Unknown capability keys are always denied and listed in `denied`.
 */
export function resolveAppContainerCapabilities({
  permissionLevel = 'P0',
  requested = {},
  policy = null,
} = {}) {
  const ceiling = Object.hasOwn(PERMISSION_CEILINGS, permissionLevel)
    ? PERMISSION_CEILINGS[permissionLevel]
    : PERMISSION_CEILINGS.P0;
  const effectivePolicy = policy && typeof policy === 'object' ? policy : ceiling;
  const reqObj = requested && typeof requested === 'object' && !Array.isArray(requested)
    ? requested
    : { workspaceRead: true };

  const afterPolicy = intersectCapabilities(reqObj, effectivePolicy);
  const effective = intersectCapabilities(afterPolicy, ceiling);
  const denied = [];

  for (const [key, val] of Object.entries(reqObj)) {
    if (!APPCONTAINER_CAPABILITY_KEYS.includes(key)) {
      denied.push(key);
    } else if (val === true && !effective[key]) {
      denied.push(key);
    }
  }

  const capabilitySids = [];
  if (effective.networkInternet) capabilitySids.push(CAPABILITY_SIDS.networkInternet);
  // Z2-007: networkLoopback intentionally never emits S-1-15-3-3 (LAN).
  if (effective.networkLoopback) denied.push('networkLoopback_lan_sid_blocked');

  return {
    permissionLevel: Object.hasOwn(PERMISSION_CEILINGS, permissionLevel) ? permissionLevel : 'P0',
    effective,
    denied,
    capabilitySids,
  };
}

function quoteWin32Arg(arg) {
  const s = String(arg ?? '');
  if (s.length > 0 && !/[\s"]/.test(s)) return s;
  let out = '"';
  let bs = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') {
      bs += 1;
    } else if (ch === '"') {
      out += '\\'.repeat(bs * 2 + 1) + '"';
      bs = 0;
    } else {
      out += '\\'.repeat(bs) + ch;
      bs = 0;
    }
  }
  out += '\\'.repeat(bs * 2) + '"';
  return out;
}

function sanitizeProfileName(raw, { ephemeralProfile = true } = {}) {
  const nonce = `${crypto.randomBytes(6).toString('hex')}.${process.pid}`;
  const clean = String(raw || '').replace(/[^A-Za-z0-9._-]/g, '_');
  if (clean && !ephemeralProfile) return clean.slice(0, 64);
  if (ephemeralProfile) {
    const prefix = `DfV2.${nonce}`;
    const remaining = Math.max(0, 64 - prefix.length - 1);
    return remaining > 0 && clean ? `${prefix}.${clean.slice(0, remaining)}` : prefix.slice(0, 64);
  }
  return `DfV2.AppC.${nonce}`.slice(0, 64);
}

async function runPwshAppContainerAction(action, envVars, timeoutMs) {
  const pwshExe = resolveTrustedPwshExe();
  const { stdout } = await execFileAsync(
    pwshExe,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', WIN32_APPCONTAINER_RUNNER_PS1, '-Action', action],
    {
      timeout: Math.max(10_000, timeoutMs + 15_000),
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: { ...buildHygieneEnv(process.env), ...envVars },
    },
  );
  return String(stdout || '').trim();
}

function grantWorkspaceAcl(workspaceDir, sid, allowWrite) {
  const icacls = resolveSystem32Binary('icacls.exe');
  const perm = allowWrite ? '(OI)(CI)M' : '(OI)(CI)RX';
  execFileSync(icacls, [workspaceDir, '/grant', `*${sid}:${perm}`], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function revokeWorkspaceAcl(workspaceDir, sid) {
  if (!workspaceDir || !sid) return { ok: true, error: '' };
  try {
    const icacls = resolveSystem32Binary('icacls.exe');
    execFileSync(icacls, [workspaceDir, '/remove:g', `*${sid}`], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, error: '' };
  } catch (err) {
    return { ok: false, error: String(err?.message || err || 'ACL_REVOKE_FAILED').slice(0, 160) };
  }
}

/**
 * Executes a process inside a Windows AppContainer (no admin required) with JobObject
 * termination and scoped NTFS workspace grants. Clean-room adaptation of sandboxrs-windows.
 */
export async function runInWindowsAppContainer({
  command,
  args = [],
  rawCommandLine = '',
  allowUnsafeRawCommandLine = false,
  cwd = '',
  workspaceDir = '',
  allowedWorkspaceRoot = '',
  env = {},
  allowedExtraEnvKeys = null,
  stdinText = '',
  profileName = '',
  ephemeralProfile = true,
  capabilities = null,
  permissionLevel = 'P0',
  policy = null,
  timeoutMs = 15_000,
  maxOutputBytes = 262_144,
  _deps = null,
} = {}) {
  if (process.platform !== 'win32' && !_deps) {
    return {
      ok: false,
      supported: false,
      reason: 'WINDOWS_ONLY',
      exitCode: -1,
      timedOut: false,
      appContainerSid: '',
      capabilities: resolveAppContainerCapabilities({ permissionLevel, requested: capabilities || {}, policy }).effective,
      stdout: '',
      stderr: '',
      errorCode: 'WINDOWS_ONLY',
      aclRevoked: true,
    };
  }
  if (typeof command !== 'string' || !command.trim()) {
    throw new ArbiterError('ERR_INVALID_COMMAND', 400, 'AppContainer command must be a non-empty string.');
  }
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
    throw new ArbiterError('ERR_INVALID_ARGV', 400, 'AppContainer args must be an array of strings.');
  }

  const resolvedCaps = resolveAppContainerCapabilities({
    permissionLevel,
    requested: capabilities || { workspaceRead: true, workspaceWrite: permissionLevel !== 'P0', processSpawn: true },
    policy,
  });
  const effectiveProfile = sanitizeProfileName(profileName, { ephemeralProfile });
  const absWorkspace = workspaceDir ? path.resolve(workspaceDir) : '';
  const absCwd = cwd ? path.resolve(cwd) : absWorkspace;
  const resolvedCommand = path.isAbsolute(command)
    ? command
    : resolveSystem32Binary(command);
  if (rawCommandLine && allowUnsafeRawCommandLine !== true) {
    throw new ArbiterError('ERR_RAW_CMDLINE_FORBIDDEN', 400, 'rawCommandLine bypasses quoteWin32Arg/resolvedCommand and is disabled by default.');
  }
  const cmdLine = rawCommandLine
    ? String(rawCommandLine)
    : [resolvedCommand, ...args].map(quoteWin32Arg).join(' ');
  const safeTimeout = Math.max(100, Math.min(300_000, Math.floor(Number(timeoutMs) || 15_000)));
  const safeCap = Math.max(1024, Math.min(8 * 1024 * 1024, Math.floor(Number(maxOutputBytes) || 262_144)));
  const childEnv = buildAppContainerEnv(process.env, env, { allowedExtraKeys: allowedExtraEnvKeys });
  const stdinB64 = stdinText ? Buffer.from(String(stdinText), 'utf8').toString('base64') : '';

  const ensureFn = _deps?.ensureProfile || ((prof) => runPwshAppContainerAction('ensure', {
    DF_APPC_PROFILE: prof,
    DF_APPC_EPHEMERAL: ephemeralProfile ? '1' : '0',
  }, safeTimeout));
  const grantFn = _deps?.grantAcl || grantWorkspaceAcl;
  const revokeFn = _deps?.revokeAcl || revokeWorkspaceAcl;
  const runFn = _deps?.runProcess || ((vars) => runPwshAppContainerAction('run', vars, safeTimeout));
  const deleteFn = _deps?.deleteProfile || ((prof) => runPwshAppContainerAction('delete', { DF_APPC_PROFILE: prof }, 10_000));

  if (absWorkspace && fs.existsSync(absWorkspace)) {
    const wsLstat = fs.lstatSync(absWorkspace);
    if (wsLstat.isSymbolicLink()) {
      throw new ArbiterError('ERR_WORKSPACE_SYMLINK_REFUSED', 403, `AppContainer refuses symlink/reparse workspaceDir: ${absWorkspace}`);
    }
    const parsedWs = path.parse(absWorkspace);
    if (absWorkspace.toLowerCase() === parsedWs.root.toLowerCase()) {
      throw new ArbiterError('ERR_WORKSPACE_ROOT_REFUSED', 403, 'AppContainer refuses granting ACL on filesystem root.');
    }
    if (allowedWorkspaceRoot) {
      const realRoot = fs.realpathSync(path.resolve(allowedWorkspaceRoot));
      const realWs = fs.realpathSync(absWorkspace);
      const rel = path.relative(realRoot, realWs);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new ArbiterError('ERR_WORKSPACE_OUTSIDE_ROOT', 403, 'AppContainer workspaceDir escapes allowedWorkspaceRoot.');
      }
    }
  }

  let appContainerSid = '';
  let profileCreated = false;
  let aclGrantAttempted = false;
  let aclRevokeWarning = '';
  let profileDeleteWarning = '';
  let parsed = null;
  let primaryError = null;
  try {
    try {
      appContainerSid = await ensureFn(effectiveProfile);
      profileCreated = true;

      if (absWorkspace && fs.existsSync(absWorkspace) && (resolvedCaps.effective.workspaceRead || resolvedCaps.effective.workspaceWrite)) {
        aclGrantAttempted = true;
        await grantFn(absWorkspace, appContainerSid, resolvedCaps.effective.workspaceWrite);
      }

      const rawOut = await runFn({
        DF_APPC_PROFILE: effectiveProfile,
        DF_APPC_APP: resolvedCommand,
        DF_APPC_CMD: cmdLine,
        DF_APPC_CWD: absCwd || '',
        DF_APPC_CAPS: resolvedCaps.capabilitySids.join(','),
        DF_APPC_ALLOW_SPAWN: resolvedCaps.effective.processSpawn ? '1' : '0',
        DF_APPC_TIMEOUT: String(safeTimeout),
        DF_APPC_MAX_BYTES: String(safeCap),
        DF_APPC_ENV_JSON: JSON.stringify(childEnv),
        DF_APPC_STDIN_B64: stdinB64,
      });

      parsed = typeof rawOut === 'string' ? JSON.parse(rawOut) : rawOut;
    } catch (err) {
      primaryError = err;
      throw err;
    } finally {
      if (aclGrantAttempted && absWorkspace && appContainerSid) {
        try {
          const rev = await revokeFn(absWorkspace, appContainerSid);
          if (!rev || rev.ok === false) aclRevokeWarning = String(rev?.error || 'ACL_REVOKE_FAILED');
        } catch (revErr) {
          aclRevokeWarning = String(revErr?.message || revErr || 'ACL_REVOKE_FAILED');
        }
        if (primaryError && aclRevokeWarning) {
          primaryError.aclRevokeWarning = aclRevokeWarning;
        }
      }
    }
  } finally {
    if (ephemeralProfile && profileCreated) {
      try {
        await Promise.resolve(deleteFn(effectiveProfile));
      } catch (delErr) {
        profileDeleteWarning = String(delErr?.message || delErr || 'PROFILE_DELETE_FAILED').slice(0, 160);
        if (primaryError) primaryError.profileDeleteWarning = profileDeleteWarning;
      }
    }
  }
  return {
    ok: Boolean(parsed.Ok),
    supported: true,
    exitCode: Number(parsed.ExitCode),
    timedOut: Boolean(parsed.TimedOut),
    outputLimitExceeded: Boolean(parsed.OutputLimitExceeded),
    jobObjectUsed: Boolean(parsed.JobObjectUsed),
    appContainerSid: String(parsed.AppContainerSid || appContainerSid),
    capabilities: resolvedCaps.effective,
    deniedCapabilities: resolvedCaps.denied,
    stdout: String(parsed.Stdout || ''),
    stderr: String(parsed.Stderr || ''),
    errorCode: String(parsed.ErrorCode || ''),
    aclRevoked: !aclRevokeWarning,
    profileDeleted: ephemeralProfile ? !profileDeleteWarning : true,
    ...(aclRevokeWarning ? { aclRevokeWarning } : {}),
    ...(profileDeleteWarning ? { profileDeleteWarning } : {}),
  };
}

/**
 * Self-probe verifying Windows AppContainer actually blocks writes outside workspace
 * and blocks writes inside workspace under read-only P0, while allowing writes under P1.
 */
export async function probeAppContainerSandbox({
  workspaceDir = '',
  outsideProbeDir = '',
  timeoutMs = 15_000,
} = {}) {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      supported: false,
      reason: 'WINDOWS_ONLY',
      outsideWriteBlocked: false,
      workspaceWriteAllowed: false,
      readOnlyWriteBlocked: false,
      appContainerSid: '',
      details: {},
    };
  }

  let ownTmpRoot = '';
  try {
    if (!workspaceDir || !outsideProbeDir) {
      ownTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-appc-probe-'));
    }
    const wsDir = workspaceDir ? path.resolve(workspaceDir) : path.join(ownTmpRoot, 'workspace');
    const outDir = outsideProbeDir ? path.resolve(outsideProbeDir) : path.join(ownTmpRoot, 'outside');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const cmdExe = resolveSystem32Binary('cmd.exe');
    const token = crypto.randomBytes(6).toString('hex');
    const outsideTarget = path.join(outDir, `outside-${token}.txt`);
    const wsWriteTarget = path.join(wsDir, `ws-write-${token}.txt`);
    const wsRoTarget = path.join(wsDir, `ws-ro-${token}.txt`);

    const outsideRes = await runInWindowsAppContainer({
      command: cmdExe,
      rawCommandLine: `"${cmdExe}" /d /s /c "echo probe > "${outsideTarget}""`,
      allowUnsafeRawCommandLine: true,
      cwd: wsDir,
      workspaceDir: wsDir,
      permissionLevel: 'P1',
      capabilities: { workspaceRead: true, workspaceWrite: true, processSpawn: true },
      timeoutMs,
    });
    const outsideFileExists = fs.existsSync(outsideTarget);
    const outsideWriteBlocked = !outsideFileExists && outsideRes.exitCode !== 0 && !outsideRes.errorCode;

    const wsWriteRes = await runInWindowsAppContainer({
      command: cmdExe,
      rawCommandLine: `"${cmdExe}" /d /s /c "echo probe > "${wsWriteTarget}""`,
      allowUnsafeRawCommandLine: true,
      cwd: wsDir,
      workspaceDir: wsDir,
      permissionLevel: 'P1',
      capabilities: { workspaceRead: true, workspaceWrite: true, processSpawn: true },
      timeoutMs,
    });
    const workspaceWriteAllowed = fs.existsSync(wsWriteTarget) && wsWriteRes.ok;

    const wsRoRes = await runInWindowsAppContainer({
      command: cmdExe,
      rawCommandLine: `"${cmdExe}" /d /s /c "echo probe > "${wsRoTarget}""`,
      allowUnsafeRawCommandLine: true,
      cwd: wsDir,
      workspaceDir: wsDir,
      permissionLevel: 'P0',
      capabilities: { workspaceRead: true, workspaceWrite: false, processSpawn: true },
      timeoutMs,
    });
    const wsRoExists = fs.existsSync(wsRoTarget);
    const readOnlyWriteBlocked = !wsRoExists && wsRoRes.exitCode !== 0 && !wsRoRes.errorCode;

    try { fs.rmSync(outsideTarget, { force: true }); } catch {}
    try { fs.rmSync(wsWriteTarget, { force: true }); } catch {}
    try { fs.rmSync(wsRoTarget, { force: true }); } catch {}

    return {
      ok: Boolean(outsideWriteBlocked && workspaceWriteAllowed && readOnlyWriteBlocked),
      supported: true,
      outsideWriteBlocked,
      workspaceWriteAllowed,
      readOnlyWriteBlocked,
      appContainerSid: wsWriteRes.appContainerSid || outsideRes.appContainerSid || '',
      details: {
        outsideExitCode: outsideRes.exitCode,
        outsideErrorCode: outsideRes.errorCode,
        outsideStderr: outsideRes.stderr.slice(0, 200),
        workspaceWriteExitCode: wsWriteRes.exitCode,
        workspaceWriteErrorCode: wsWriteRes.errorCode,
        workspaceWriteStderr: wsWriteRes.stderr.slice(0, 200),
        readOnlyExitCode: wsRoRes.exitCode,
        readOnlyErrorCode: wsRoRes.errorCode,
        readOnlyStderr: wsRoRes.stderr.slice(0, 200),
      },
    };
  } finally {
    if (ownTmpRoot) {
      try { fs.rmSync(ownTmpRoot, { recursive: true, force: true }); } catch {}
    }
  }
}
