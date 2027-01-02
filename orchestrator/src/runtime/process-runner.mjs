import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { ArbiterError } from '../ledger/db.mjs';
import { CredentialBroker } from '../adapters/credential-broker.mjs';
import {
  resolveAppContainerCapabilities,
  runInWindowsAppContainer,
} from './appcontainer-sandbox.mjs';
import { killProcessTree, runWithWin32JobObject, spawnJobBoundProcess } from './job-object.mjs';
import { validateToolExecution } from './malfex-guard.mjs';

export const PERMISSION_LEVELS = Object.freeze(['P0', 'P1', 'P2', 'P3']);
const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
const LEASE_PLACEHOLDER_RE = /^__DF_LEASE_[0-9a-f]{16}__$/i;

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
  allowedExtraEnvKeys = null,
  runId = '',
  credentialBroker = null,
  scrubEnv = true,
  redactOutput = true,
  timeoutMs = 30000,
  drainGraceMs = 400,
  maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES,
  logDir = '',
  runLabel = 'cmd',
  runnerVerified = false,
  permissionLevel = 'P0',
  sandboxActive = false,
  readOnlySafe = false,
  useWin32JobObject = undefined,
  sandboxMode = 'job_object',
  workspaceDir = '',
  capabilities = null,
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

  const safeRunLabel = String(runLabel || 'run').trim();
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(safeRunLabel)) {
    throw new Error('INVALID_RUN_LABEL');
  }

  const activeBroker = credentialBroker instanceof CredentialBroker ? credentialBroker : new CredentialBroker();
  const effectiveRunId = String(runId || safeRunLabel || 'sandbox-run');
  const leaseTtlMs = Math.max(10_000, Number(timeoutMs) || 30_000);
  const shouldScrub = scrubEnv !== false;
  const shouldRedact = redactOutput !== false;
  const cleanOut = (text) => (shouldRedact ? activeBroker.redactSecrets(String(text || '')) : String(text || ''));
  let scrubbedBaseEnv = process.env;
  let scrubbedChildEnv = env || {};

  try {
    if (shouldScrub) {
      scrubbedBaseEnv = activeBroker.issueChildLeaseEnv(process.env, { runId: effectiveRunId, ttlMs: leaseTtlMs });
      scrubbedChildEnv = activeBroker.issueChildLeaseEnv(env || {}, { runId: effectiveRunId, ttlMs: leaseTtlMs });
      if (credentialBroker === null && env && typeof env === 'object') {
        for (const [k, v] of Object.entries(env)) {
          if (typeof v === 'string' && LEASE_PLACEHOLDER_RE.test(v) && !Object.hasOwn(scrubbedChildEnv, k)) {
            scrubbedChildEnv[k] = v;
          }
        }
      }
    }

    if (sandboxMode === 'appcontainer') {
      const startedAtAppC = Date.now();
      const resolvedCaps = resolveAppContainerCapabilities({
        permissionLevel: perm.effectiveLevel,
        requested: capabilities || { workspaceRead: true, workspaceWrite: perm.effectiveLevel !== 'P0', processSpawn: true },
      });
      const appcRes = await runInWindowsAppContainer({
        command,
        args,
        cwd,
        workspaceDir: workspaceDir || cwd,
        env: scrubbedChildEnv,
        allowedExtraEnvKeys,
        stdinText,
        capabilities: resolvedCaps.effective,
        permissionLevel: perm.effectiveLevel,
        timeoutMs,
        maxOutputBytes: Math.max(1024, Number(maxBufferBytes) || DEFAULT_MAX_BUFFER_BYTES),
      });
      const safeAppcStdout = cleanOut(appcRes.stdout);
      const safeAppcStderr = cleanOut(appcRes.stderr);
      let appcStdoutPath = null;
      let appcStderrPath = null;
      if (logDir) {
        await fs.mkdir(logDir, { recursive: true });
        appcStdoutPath = path.join(logDir, `${safeRunLabel}.stdout.log`);
        appcStderrPath = path.join(logDir, `${safeRunLabel}.stderr.log`);
        await fs.writeFile(appcStdoutPath, safeAppcStdout, 'utf8');
        await fs.writeFile(appcStderrPath, safeAppcStderr, 'utf8');
      }
      return {
        ok: appcRes.ok,
        supported: appcRes.supported,
        exitCode: appcRes.exitCode,
        signal: appcRes.timedOut ? 'SIGKILL' : null,
        timedOut: appcRes.timedOut,
        sandboxMode: 'appcontainer',
        osJobObjectBound: Boolean(appcRes.jobObjectUsed),
        jobObjectUsed: Boolean(appcRes.jobObjectUsed),
        cleanupMechanism: appcRes.jobObjectUsed ? 'win32_appcontainer_job_object' : (appcRes.supported ? 'win32_appcontainer_not_bound' : 'unsupported'),
        jobStrategy: appcRes.jobObjectUsed ? 'win32_appcontainer_job_object' : (appcRes.supported ? 'win32_appcontainer_not_bound' : 'unsupported'),
        appContainerSid: appcRes.appContainerSid,
        capabilities: appcRes.capabilities,
        aclRevoked: appcRes.aclRevoked !== false,
        ...(appcRes.aclRevokeWarning ? { aclRevokeWarning: appcRes.aclRevokeWarning } : {}),
        durationMs: Date.now() - startedAtAppC,
        stdout: safeAppcStdout,
        stderr: safeAppcStderr,
        errorCode: appcRes.errorCode || '',
        stdoutPath: appcStdoutPath,
        stderrPath: appcStderrPath,
        permissionLevel: perm.effectiveLevel,
        degradedToReadOnly: perm.degraded,
        brokeredEnv: shouldScrub,
        outputRedacted: shouldRedact,
      };
    }

    const explicitWin32Job = useWin32JobObject === true;
    const defaultWin32Job = useWin32JobObject === undefined
      && sandboxMode === 'job_object'
      && process.platform === 'win32'
      && !stdinText
      && !logDir;
    if (explicitWin32Job || defaultWin32Job) {
      if (process.platform !== 'win32') {
        throw new ArbiterError('ERR_WIN32_JOB_OBJECT_UNSUPPORTED', 501, 'useWin32JobObject requires Windows.');
      }
      if (stdinText || logDir) {
        throw new ArbiterError(
          'ERR_JOB_RUNNER_UNSUPPORTED_OPTIONS',
          400,
          'useWin32JobObject does not support stdinText or logDir; refusing silent fallback.'
        );
      }
      const startedAtJob = Date.now();
      const jobRes = await runWithWin32JobObject({
        command,
        args,
        cwd,
        baseEnv: scrubbedBaseEnv,
        env: scrubbedChildEnv,
        timeoutMs,
        maxOutputBytes: Math.max(1024, Number(maxBufferBytes) || DEFAULT_MAX_BUFFER_BYTES),
      });
      const effectiveExitCode = jobRes.ok
        ? jobRes.exitCode
        : (jobRes.exitCode !== 0 ? jobRes.exitCode : 1);
      return {
        ok: jobRes.ok,
        exitCode: effectiveExitCode,
        signal: jobRes.timedOut ? 'SIGKILL' : null,
        timedOut: jobRes.timedOut,
        outputLimitExceeded: jobRes.outputLimitExceeded,
        forcedDescendantsTerminated: jobRes.forcedDescendantsTerminated,
        sandboxMode: 'job_object',
        osJobObjectBound: Boolean(jobRes.jobObjectUsed),
        jobObjectUsed: Boolean(jobRes.jobObjectUsed),
        cleanupMechanism: 'win32_job_object',
        jobStrategy: 'win32_job_object_kill_on_close',
        activeProcessesRemaining: jobRes.activeProcessesRemaining,
        durationMs: Date.now() - startedAtJob,
        stdout: cleanOut(jobRes.stdout),
        stderr: cleanOut(jobRes.stderr),
        stdoutPath: null,
        stderrPath: null,
        permissionLevel: perm.effectiveLevel,
        degradedToReadOnly: perm.degraded,
        brokeredEnv: shouldScrub,
        outputRedacted: shouldRedact,
      };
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

    if (logDir) {
      await fs.mkdir(logDir, { recursive: true });
      stdoutPath = path.join(logDir, `${safeRunLabel}.stdout.log`);
      stderrPath = path.join(logDir, `${safeRunLabel}.stderr.log`);
      try {
        stdoutStream = await openFileStream(stdoutPath);
        stderrStream = await openFileStream(stderrPath);
      } catch (openErr) {
        stdoutStream?.destroy();
        stderrStream?.destroy();
        stdoutStream = null;
        stderrStream = null;
        throw openErr;
      }
      const onStreamFatal = () => {
        try { stdoutStream?.destroy(); } catch {}
        try { stderrStream?.destroy(); } catch {}
      };
      stdoutStream.on('error', onStreamFatal);
      stderrStream.on('error', onStreamFatal);
    }

    const capBytes = Math.max(1024, Number(maxBufferBytes) || DEFAULT_MAX_BUFFER_BYTES);
    const startedAt = Date.now();
    let proc;
    try {
      proc = spawnJobBoundProcess(command, args, { cwd, baseEnv: scrubbedBaseEnv, env: scrubbedChildEnv });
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
    let stdoutLogWriteErr = null;
    let stderrLogWriteErr = null;
    const createRedactingWriter = (stream, setErr) => {
      if (!stream) return { push() {}, end() {} };
      let pending = '';
      const writeChunk = (text) => {
        if (!text || stream.destroyed) return;
        try { stream.write(shouldRedact ? activeBroker.redactSecrets(text) : text); } catch (err) { setErr(err); }
      };
      return {
        push(buf) {
          if (!shouldRedact) {
            if (!stream.destroyed) stream.write(buf);
            return;
          }
          pending += buf.toString('utf8');
          const beginIdx = pending.indexOf('-----BEGIN ');
          if (beginIdx >= 0) {
            const endMarker = pending.indexOf('-----END ', beginIdx);
            if (endMarker < 0) {
              if (beginIdx > 0) {
                writeChunk(pending.slice(0, beginIdx));
                pending = pending.slice(beginIdx);
              }
              if (pending.length > 16384) {
                writeChunk(pending);
                pending = '';
              }
              return;
            }
            const endLineIdx = pending.indexOf('-----', endMarker + 9);
            if (endLineIdx < 0) return;
            writeChunk(pending.slice(0, endLineIdx + 5));
            pending = pending.slice(endLineIdx + 5);
          }
          const lastNl = pending.lastIndexOf('\n');
          if (lastNl >= 0) {
            writeChunk(pending.slice(0, lastNl + 1));
            pending = pending.slice(lastNl + 1);
          } else if (pending.length > 16384) {
            writeChunk(pending);
            pending = '';
          }
        },
        end() {
          if (shouldRedact && pending) {
            writeChunk(pending);
            pending = '';
          }
        },
      };
    };
    const stdoutWriter = createRedactingWriter(stdoutStream, (e) => { stdoutLogWriteErr = e; });
    const stderrWriter = createRedactingWriter(stderrStream, (e) => { stderrLogWriteErr = e; });

    if (child.stdout) {
      child.stdout.on('data', (d) => {
        if (outBytes < capBytes) {
          const take = d.subarray(0, capBytes - outBytes);
          outChunks.push(take);
          outBytes += take.length;
        }
        stdoutWriter.push(d);
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (d) => {
        if (errBytes < capBytes) {
          const take = d.subarray(0, capBytes - errBytes);
          errChunks.push(take);
          errBytes += take.length;
        }
        stderrWriter.push(d);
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
      stdoutWriter.end();
      stdoutStream.end();
      await finished(stdoutStream).catch((e) => { stdoutLogWriteErr = stdoutLogWriteErr || e; });
    }
    if (stderrStream) {
      stderrWriter.end();
      stderrStream.end();
      await finished(stderrStream).catch((e) => { stderrLogWriteErr = stderrLogWriteErr || e; });
    }
    if (stdoutLogWriteErr || stderrLogWriteErr) {
      throw stdoutLogWriteErr || stderrLogWriteErr;
    }

    return {
      exitCode: exitInfo.code ?? (timedOut ? 124 : 1),
      signal: exitInfo.signal || null,
      timedOut,
      sandboxMode,
      osJobObjectBound: Boolean(proc.osJobObjectBound),
      jobObjectUsed: false,
      fallbackReason: (stdinText || logDir) ? 'JOB_RUNNER_UNSUPPORTED_OPTIONS' : 'EXPLICIT_OPT_OUT',
      cleanupMechanism: proc.cleanupMechanism,
      jobStrategy: proc.jobStrategy,
      durationMs: Date.now() - startedAt,
      stdout: cleanOut(Buffer.concat(outChunks).toString('utf8')),
      stderr: cleanOut(Buffer.concat(errChunks).toString('utf8')),
      stdoutPath: stdoutPath || null,
      stderrPath: stderrPath || null,
      permissionLevel: perm.effectiveLevel,
      degradedToReadOnly: perm.degraded,
      brokeredEnv: shouldScrub,
      outputRedacted: shouldRedact,
    };
  } finally {
    if (shouldScrub) {
      activeBroker.revokeRunLeases(effectiveRunId);
    }
  }
}
