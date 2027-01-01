import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildHygieneEnv,
  normalizeWindowsPath,
  runWithWin32JobObject,
} from '../src/runtime/job-object.mjs';
import { runSandboxedCommand } from '../src/runtime/process-runner.mjs';

test('T-575: normalizeWindowsPath deduplicates, drops missing local dirs, preserves UNC without probing, and enforces length cap', () => {
  const probed = [];
  const existsMock = (p) => {
    probed.push(p);
    return p === 'C:\\Windows\\System32' || p === 'C:\\Tools\\Bin';
  };
  const raw = 'C:\\Windows\\System32;c:\\windows\\system32\\;C:\\Missing\\Dir;\\\\server\\share\\bin;C:\\Tools\\Bin';
  const normalized = normalizeWindowsPath(raw, { maxLength: 200, existsSync: existsMock });
  assert.equal(normalized, 'C:\\Windows\\System32;\\\\server\\share\\bin;C:\\Tools\\Bin');
  assert.equal(probed.some((p) => p.startsWith('\\\\')), false, 'UNC path must never be probed');

  assert.throws(
    () => normalizeWindowsPath('C:\\Windows\\System32;C:\\Tools\\Bin', { maxLength: 10, existsSync: existsMock }),
    (err) => err.code === 'ERR_PATH_TOO_LONG',
  );
});

test('T-575: buildHygieneEnv sets Windows toolchain hygiene flags and preserves ProgramFiles', () => {
  const env = buildHygieneEnv({
    PATH: process.env.PATH,
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    GITHUB_TOKEN: 'secret-must-be-stripped',
  });
  assert.equal(env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH, '0');
  assert.equal(env.DOTNET_NOLOGO, 'true');
  assert.equal(env.GOTOOLCHAIN, 'local');
  assert.equal(env.MSBUILDDISABLENODEREUSE, '1');
  assert.equal(env.ProgramFiles, 'C:\\Program Files');
  assert.equal(env['ProgramFiles(x86)'], 'C:\\Program Files (x86)');
  assert.equal(env.GITHUB_TOKEN, undefined);
  const pathKeys = Object.keys(env).filter((k) => k.toLowerCase() === 'path');
  assert.equal(pathKeys.length, process.platform === 'win32' ? 1 : pathKeys.length);

  if (process.platform === 'win32') {
    const merged = buildHygieneEnv(
      { PATH: 'C:\\Windows\\System32' },
      { Path: 'C:\\Windows\\System32;C:\\Windows' },
    );
    const mergedPathKeys = Object.keys(merged).filter((k) => k.toLowerCase() === 'path');
    assert.equal(mergedPathKeys.length, 1);
    assert.equal(mergedPathKeys[0], 'Path');
    assert.match(merged.Path, /System32/i);
  }
});

test('T-575: runSandboxedCommand rejects unsupported options with useWin32JobObject instead of silent fallback', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(
    () => runSandboxedCommand({
      command: process.execPath,
      args: ['-e', 'console.log(1)'],
      runnerVerified: true,
      permissionLevel: 'P1',
      sandboxActive: true,
      useWin32JobObject: true,
      stdinText: 'hello',
    }),
    (err) => err.code === 'ERR_JOB_RUNNER_UNSUPPORTED_OPTIONS',
  );
  await assert.rejects(
    () => runSandboxedCommand({
      command: process.execPath,
      args: ['-e', 'console.log(1)'],
      runnerVerified: true,
      permissionLevel: 'P1',
      sandboxActive: true,
      useWin32JobObject: true,
      logDir: 'C:\\Windows\\Temp',
    }),
    (err) => err.code === 'ERR_JOB_RUNNER_UNSUPPORTED_OPTIONS',
  );
});

test('T-575: runWithWin32JobObject runs inside a real Job Object, enforces output cap and timeout', { skip: process.platform !== 'win32' }, async () => {
  const okRes = await runWithWin32JobObject({
    command: process.execPath,
    args: ['-e', 'console.log("JOB_OK_T575")'],
    timeoutMs: 10_000,
    maxOutputBytes: 64 * 1024,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.exitCode, 0);
  assert.equal(okRes.jobObjectUsed, true);
  assert.equal(okRes.activeProcessesRemaining, 0);
  assert.match(okRes.stdout, /JOB_OK_T575/);

  const viaRunner = await runSandboxedCommand({
    command: process.execPath,
    args: ['-e', 'console.log("RUNNER_JOB_OK")'],
    runnerVerified: true,
    permissionLevel: 'P1',
    sandboxActive: true,
    useWin32JobObject: true,
    timeoutMs: 10_000,
  });
  assert.equal(viaRunner.exitCode, 0);
  assert.equal(viaRunner.jobObjectUsed, true);
  assert.match(viaRunner.stdout, /RUNNER_JOB_OK/);

  const capRes = await runWithWin32JobObject({
    command: process.execPath,
    args: ['-e', 'process.stdout.write("A".repeat(20000))'],
    timeoutMs: 10_000,
    maxOutputBytes: 4096,
  });
  assert.equal(capRes.outputLimitExceeded, true);
  assert.equal(capRes.ok, false);
  assert.equal(capRes.activeProcessesRemaining, 0);

  const timeoutRes = await runWithWin32JobObject({
    command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 15000)'],
    timeoutMs: 250,
    maxOutputBytes: 64 * 1024,
  });
  assert.equal(timeoutRes.timedOut, true);
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.activeProcessesRemaining, 0);
});

test('T-615 IMP-0342: default sandboxMode=job_object binds Win32 Job Object and fallback exposes binding flags', { skip: process.platform !== 'win32' }, async () => {
  const defaultRes = await runSandboxedCommand({
    command: process.execPath,
    args: ['-e', 'console.log("DEFAULT_JOB_OK")'],
    runnerVerified: true,
    permissionLevel: 'P1',
    sandboxActive: true,
    timeoutMs: 10_000,
  });
  assert.equal(defaultRes.exitCode, 0);
  assert.equal(defaultRes.sandboxMode, 'job_object');
  assert.equal(defaultRes.osJobObjectBound, true);
  assert.equal(defaultRes.jobObjectUsed, true);
  assert.equal(defaultRes.cleanupMechanism, 'win32_job_object');
  assert.match(defaultRes.stdout, /DEFAULT_JOB_OK/);

  const fallbackRes = await runSandboxedCommand({
    command: process.execPath,
    args: ['-e', 'console.log("FALLBACK_OK")'],
    runnerVerified: true,
    permissionLevel: 'P1',
    sandboxActive: true,
    useWin32JobObject: false,
    timeoutMs: 10_000,
  });
  assert.equal(fallbackRes.exitCode, 0);
  assert.equal(fallbackRes.osJobObjectBound, false);
  assert.equal(fallbackRes.jobObjectUsed, false);
  assert.equal(fallbackRes.cleanupMechanism, 'win32_taskkill_tree');
  assert.equal(fallbackRes.jobStrategy, 'win32_taskkill_tree_no_job_object');
});
