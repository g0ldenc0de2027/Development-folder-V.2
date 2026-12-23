import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { ArbiterError } from '../ledger/db.mjs';
import { killProcessTree, spawnJobBoundProcess } from './job-object.mjs';
import { validateToolExecution } from './malfex-guard.mjs';

export const PERMISSION_LEVELS = Object.freeze(['P0', 'P1', 'P2', 'P3']);
const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;

/**
 * Fail-closed permission level resolver (P0..P3).
 * Unverified runners ALWAYS degrade to P0 (read-only); unavailable sandbox NEVER falls back silently.
 * @param {{ runnerVerified?: boolean, requestedLevel?: string, sandboxAvailable?: boolean, sandboxRequired?: boolean }} opts
 */
export function resolvePermissionLevel({
  runnerVerified = false,
  requestedLevel = 'P0',
  sandboxAvailable = false,
  sandboxRequired = true,
} = {}) {
  if (!PERMISSION_LEVELS.includes(requestedLevel)) {
    throw new ArbiterError('ERR_INVALID_PERMISSION_LEVEL', 400, `Unsupported permission level "${requestedLevel}".`);
  }
  if (!runnerVerified) {
    return {
      effectiveLevel: 'P0',
      degraded: requestedLevel !== 'P0',
      reason: 'UNVERIFIED_RUNNER_FAIL_CLOSED',
    };
  }
  if (sandboxRequired && !sandboxAvailable && requestedLevel !== 'P0') {
    throw new ArbiterError(
      'ERR_SANDBOX_UNAVAILABLE_FAIL_CLOSED',
      403,
      'Sandbox unavailable: refusing silent fallback to unsandboxed execution.',
      { requestedLevel }
    );
  }
  return {
    effectiveLevel: requestedLevel,
    degraded: false,
    reason: 'VERIFIED',
  };
}

/**
 * Enforces GitLab Duo lesson: setup scripts may NEVER execute before an attested sandbox is active.
 */
export async function runSandboxSetupScript({
  sandbox = null,
  sandboxActive = false,
  scriptCommand = '',
  args = [],
  runnerFn = null,
} = {}) {
  const verifiedSandbox = Boolean(
    sandbox && typeof sandbox === 'object' && sandbox.active === true && typeof sandbox.id === 'string' && sandbox.id.trim().length > 0
  ) || sandboxActive === true;
  if (!verifiedSandbox) {
    throw new ArbiterError(
      'ERR_SETUP_BEFORE_SANDBOX',
      403,
      'Blocked setup_script execution: sandbox must be active first.'
    );
  }
  if (typeof scriptCommand !== 'string' || !scriptCommand.trim()) {
    return { skipped: true, reason: 'EMPTY_SETUP_SCRIPT' };
  }
  if (typeof runnerFn === 'function') {
    return runnerFn(scriptCommand, args);
  }
  return runSandboxedCommand({
    command: scriptCommand,
    args,
    permissionLevel: 'P1',
    runnerVerified: true,
    sandboxActive: true,
  });
}

/**
 * Retries transient Windows file-lock errors (WinError 32 / EBUSY / EACCES / EPERM) with bounded exponential backoff.
 */
export async function withWindowsRetry(fn, { maxAttempts = 4, baseDelayMs = 40 } = {}) {
  const attempts = Math.max(1, Number(maxAttempts) || 1);
  let lastErr = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn(i + 1);
    } catch (err) {
      lastErr = err;
      const code = String(err?.code || '').toUpperCase();
      const msg = String(err?.message || '');
      const transient = code === 'EBUSY' || code === 'EACCES' || code === 'EPERM' || /being used by another process|winerror 32/i.test(msg);
      if (!transient || i + 1 >= attempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, baseDelayMs * (2 ** i)));
    }
  }
  throw lastErr;
}

function destroyChildStreams(child) {
  try { child?.stdin?.destroy(); } catch {}
  try { child?.stdout?.destroy(); } catch {}
  try { child?.stderr?.destroy(); } catch {}
}

/**
 * Executes a CLI command strictly via argv array (shell: false), delivering stdin safely,
 * enforcing P0 read-only blocking before dispatch, bounding memory buffers, and killing process trees + lingering pipes cleanly.
 */
export async function runSandboxedCommand({
  command,
  args = [],
  cwd = process.cwd(),
  stdinText = '',
  env = {},
  timeoutMs = 30000,
  drainGraceMs = 400,
  maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES,
  logDir = '',
  runLabel = 'cmd',
  runnerVerified = false,
  permissionLevel = 'P0',
  sandboxActive = false,
  readOnlySafe = false,
} = {}) {
  const perm = resolvePermissionLevel({
    runnerVerified,
    requestedLevel: permissionLevel,
    sandboxAvailable: sandboxActive,
    sandboxRequired: true,
  });

  if (perm.effectiveLevel === 'P0' && !readOnlySafe) {
    throw new ArbiterError(
      'ERR_P0_READ_ONLY_BLOCKED',
      403,
      `Blocked command "${command}": effective permission level is P0 (read-only).`,
      { permissionLevel: perm.effectiveLevel, degradedToReadOnly: perm.degraded }
    );
  }
  const baseCmd = path.basename(String(command || '')).toLowerCase();
  if (/^(?:powershell|pwsh|bash|cmd)(?:\.exe)?$/.test(baseCmd) && !readOnlySafe) {
    const toolName = baseCmd.startsWith('bash') ? 'bash' : 'powershell';
    validateToolExecution({
      toolName,
      args: { command, args },
      permissionLevel: perm.effectiveLevel,
      sandboxVerified: Boolean(sandboxActive && runnerVerified),
    });
  }

  if (typeof command !== 'string' || command.trim().length === 0 || /[&|;><`$()\r\n]/.test(command)) {
    throw new ArbiterError('ERR_UNSAFE_COMMAND', 400, `Command "${command}" contains invalid characters or is empty.`);
  }

  let stdoutStream = null;
  let stderrStream = null;
  let stdoutPath = '';
  let stderrPath = '';
  const openFileStream = async (targetPath) => {
    const stream = fsSync.createWriteStream(targetPath, { flags: 'w' });
    await new Promise((resolve, reject) => {
      stream.once('open', resolve);
      stream.once('error', reject);
    });
    stream.on('error', () => {});
    return stream;
  };

  const safeRunLabel = String(runLabel || 'run').trim();
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(safeRunLabel)) {
    throw new Error('INVALID_RUN_LABEL');
  }
  if (logDir) {
    await fs.mkdir(logDir, { recursive: true });
    stdoutPath = path.join(logDir, `${safeRunLabel}.stdout.log`);
    stderrPath = path.join(logDir, `${safeRunLabel}.stderr.log`);
    stdoutStream = await openFileStream(stdoutPath);
    stderrStream = await openFileStream(stderrPath);
  }

  const capBytes = Math.max(1024, Number(maxBufferBytes) || DEFAULT_MAX_BUFFER_BYTES);
  const startedAt = Date.now();
  let proc;
  try {
    proc = spawnJobBoundProcess(command, args, { cwd, env });
  } catch (err) {
    stdoutStream?.destroy();
    stderrStream?.destroy();
    throw err;
  }
  const { child } = proc;

  const outChunks = [];
  const errChunks = [];
  let outBytes = 0;
  let errBytes = 0;

  if (child.stdout) {
    child.stdout.on('data', (d) => {
      if (outBytes < capBytes) {
        const take = d.subarray(0, capBytes - outBytes);
        outChunks.push(take);
        outBytes += take.length;
      }
      if (stdoutStream && !stdoutStream.destroyed) stdoutStream.write(d);
    });
  }
  if (child.stderr) {
    child.stderr.on('data', (d) => {
      if (errBytes < capBytes) {
        const take = d.subarray(0, capBytes - errBytes);
        errChunks.push(take);
        errBytes += take.length;
      }
      if (stderrStream && !stderrStream.destroyed) stderrStream.write(d);
    });
  }

  if (child.stdin) {
    child.stdin.on('error', () => {});
    if (stdinText) {
      child.stdin.write(String(stdinText));
    }
    child.stdin.end();
  }

  let timedOut = false;
  let killPromise = null;
  const effectiveTimeout = Math.max(100, Number(timeoutMs) || 30000);
  const graceMs = Math.max(100, Number(drainGraceMs) || 400);

  const exitInfo = await new Promise((resolve, reject) => {
    let settled = false;
    let graceTimer = null;
    const finish = (info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(graceTimer);
      resolve(info);
    };
    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (proc.pid) {
        killPromise = killProcessTree(proc.pid).catch(() => {});
      }
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        destroyChildStreams(child);
        finish({ code: 124, signal: 'SIGKILL' });
      }, graceMs);
    }, effectiveTimeout);

    child.once('error', (err) => {
      clearTimeout(timeoutTimer);
      clearTimeout(graceTimer);
      if (proc.pid) killProcessTree(proc.pid).catch(() => {});
      destroyChildStreams(child);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.once('exit', (code, signal) => {
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        destroyChildStreams(child);
        finish({ code, signal });
      }, graceMs);
    });
    child.once('close', (code, signal) => finish({ code, signal }));
  });

  if (killPromise) {
    await killPromise;
  }

  if (stdoutStream) {
    stdoutStream.end();
    await finished(stdoutStream).catch(() => {});
  }
  if (stderrStream) {
    stderrStream.end();
    await finished(stderrStream).catch(() => {});
  }

  return {
    exitCode: exitInfo.code ?? (timedOut ? 124 : 1),
    signal: exitInfo.signal || null,
    timedOut,
    durationMs: Date.now() - startedAt,
    stdout: Buffer.concat(outChunks).toString('utf8'),
    stderr: Buffer.concat(errChunks).toString('utf8'),
    stdoutPath: stdoutPath || null,
    stderrPath: stderrPath || null,
    permissionLevel: perm.effectiveLevel,
    degradedToReadOnly: perm.degraded,
  };
}
