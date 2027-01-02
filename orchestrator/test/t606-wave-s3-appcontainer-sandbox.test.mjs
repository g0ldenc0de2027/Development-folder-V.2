import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  APPCONTAINER_CAPABILITY_KEYS,
  buildAppContainerEnv,
  intersectCapabilities,
  probeAppContainerSandbox,
  resolveAppContainerCapabilities,
  runInWindowsAppContainer,
  unionCapabilities,
} from '../src/runtime/appcontainer-sandbox.mjs';
import { runSandboxedCommand } from '../src/runtime/process-runner.mjs';
import { runCli } from '../src/cli.mjs';

test('T-606 isobox capability algebra: intersect, union, default-deny unknown keys, and P0 ceiling', () => {
  const inter = intersectCapabilities(
    { workspaceRead: true, workspaceWrite: true, bogusCap: true },
    { workspaceRead: true, networkLoopback: true, bogusCap: true },
  );
  assert.equal(inter.workspaceRead, true);
  assert.equal(inter.workspaceWrite, false);
  assert.equal(inter.networkLoopback, false);
  assert.equal('bogusCap' in inter, false);
  assert.deepEqual(Object.keys(inter).sort(), [...APPCONTAINER_CAPABILITY_KEYS].sort());

  const uni = unionCapabilities(
    { workspaceRead: true },
    { networkInternet: true, unknownX: true },
  );
  assert.equal(uni.workspaceRead, true);
  assert.equal(uni.networkInternet, true);
  assert.equal('unknownX' in uni, false);

  const p0 = resolveAppContainerCapabilities({
    permissionLevel: 'P0',
    requested: { workspaceRead: true, workspaceWrite: true, networkInternet: true, sneakyCap: true },
  });
  assert.equal(p0.effective.workspaceRead, true);
  assert.equal(p0.effective.workspaceWrite, false);
  assert.equal(p0.effective.networkInternet, false);
  assert.deepEqual(p0.capabilitySids, []);
  assert.ok(p0.denied.includes('workspaceWrite'));
  assert.ok(p0.denied.includes('networkInternet'));
  assert.ok(p0.denied.includes('sneakyCap'));

  const p3 = resolveAppContainerCapabilities({
    permissionLevel: 'P3',
    requested: { workspaceRead: true, workspaceWrite: true, networkInternet: true, networkLoopback: true },
    policy: { workspaceRead: true, workspaceWrite: true, networkInternet: false, networkLoopback: true },
  });
  assert.equal(p3.effective.networkInternet, false);
  assert.equal(p3.effective.networkLoopback, true);
  // Z2-007: networkLoopback must NEVER map to S-1-15-3-3 (privateNetworkClientServer = LAN).
  assert.deepEqual(p3.capabilitySids, []);
  assert.ok(p3.denied.includes('networkLoopback_lan_sid_blocked'));
});

test('T-606 AppContainer sandbox self-probe blocks outside writes & P0 writes while allowing P1 workspace writes', async () => {
  const probe = await probeAppContainerSandbox();
  if (process.platform !== 'win32') {
    assert.equal(probe.supported, false);
    assert.equal(probe.reason, 'WINDOWS_ONLY');
    return;
  }
  assert.equal(probe.supported, true);
  assert.equal(probe.ok, true, JSON.stringify(probe.details));
  assert.equal(probe.outsideWriteBlocked, true, JSON.stringify(probe.details));
  assert.equal(probe.workspaceWriteAllowed, true, JSON.stringify(probe.details));
  assert.equal(probe.readOnlyWriteBlocked, true, JSON.stringify(probe.details));
  assert.match(probe.appContainerSid, /^S-1-15-2-/);
});

test('T-606 runSandboxedCommand supports sandboxMode=appcontainer and CLI registers sandbox-probe', async () => {
  const cliSync = runCli(['sandbox-probe', '--json']);
  assert.equal(cliSync.exitCode, 0);
  assert.equal(cliSync.data.command, 'sandbox-probe');
  assert.equal(cliSync.data.asyncRequired, true);

  if (process.platform !== 'win32') return;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-appc-runner-'));
  try {
    const cmdExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    const res = await runSandboxedCommand({
      command: cmdExe,
      args: ['/d', '/c', 'echo', 'sandbox-ok'],
      cwd: tmp,
      workspaceDir: tmp,
      sandboxMode: 'appcontainer',
      runnerVerified: true,
      permissionLevel: 'P0',
      sandboxActive: true,
      readOnlySafe: true,
      timeoutMs: 15_000,
    });
    assert.equal(res.supported, true);
    assert.equal(res.sandboxMode, 'appcontainer');
    assert.equal(res.exitCode, 0);
    assert.match(res.stdout, /sandbox-ok/i);
    assert.match(res.appContainerSid, /^S-1-15-2-/);
    assert.equal(res.aclRevoked, true);
    assert.equal(res.osJobObjectBound, true);
    assert.equal(res.jobObjectUsed, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-615 IMP-0353: buildAppContainerEnv uses strict allowlist and partial icacls failure still revokes ACE', async () => {
  const scrubbed = buildAppContainerEnv(
    {
      SystemRoot: 'C:\\Windows',
      PATH: process.env.PATH,
      GH_TOKEN: 'fixture-gh-value',
      OPENAI_API_KEY: 'fixture-api-value',
      DATABASE_URL: 'fixture-db-endpoint',
      DF_APPC_CS: 'internal-cs',
      GIT_ASKPASS: 'evil.exe',
    },
    {
      DF_ALLOWED_CHILD: 'ok-val',
      DF_APPC_LEAK: 'blocked',
      GIT_ASKPASS: 'still-blocked',
    },
    { allowedExtraKeys: ['DF_ALLOWED_CHILD'] },
  );
  assert.equal(scrubbed.SystemRoot, 'C:\\Windows');
  assert.equal(scrubbed.DF_ALLOWED_CHILD, 'ok-val');
  assert.equal(scrubbed.NoDefaultCurrentDirectoryInExePath, '1');
  assert.equal(scrubbed.GIT_TERMINAL_PROMPT, '0');
  assert.equal(scrubbed.GH_TOKEN, undefined);
  assert.equal(scrubbed.OPENAI_API_KEY, undefined);
  assert.equal(scrubbed.DATABASE_URL, undefined);
  assert.equal(scrubbed.DF_APPC_CS, undefined);
  assert.equal(scrubbed.DF_APPC_LEAK, undefined);
  assert.equal(scrubbed.GIT_ASKPASS, undefined);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-appc-acl-'));
  try {
    const revoked = [];
    await assert.rejects(
      () => runInWindowsAppContainer({
        command: 'cmd.exe',
        args: ['/d', '/c', 'echo', 'hi'],
        workspaceDir: tmp,
        permissionLevel: 'P1',
        _deps: {
          ensureProfile: async () => 'S-1-15-2-999-1',
          grantAcl: async () => { throw new Error('PARTIAL_ICACLS_FAIL'); },
          revokeAcl: async (dir, sid) => { revoked.push({ dir, sid }); return { ok: true, error: '' }; },
          runProcess: async () => { throw new Error('SHOULD_NOT_RUN'); },
          deleteProfile: async () => {},
        },
      }),
      /PARTIAL_ICACLS_FAIL/,
    );
    assert.deepEqual(revoked, [{ dir: path.resolve(tmp), sid: 'S-1-15-2-999-1' }]);

    let deletedCalled = false;
    await assert.rejects(
      () => runInWindowsAppContainer({
        command: 'cmd.exe',
        args: ['/d', '/c', 'echo', 'hi'],
        workspaceDir: tmp,
        permissionLevel: 'P1',
        _deps: {
          ensureProfile: async () => 'S-1-15-2-999-2',
          grantAcl: async () => { throw new Error('PRIMARY_GRANT_ERR'); },
          revokeAcl: async () => { throw new Error('REVOKE_BOOM'); },
          runProcess: async () => { throw new Error('SHOULD_NOT_RUN'); },
          deleteProfile: async () => { deletedCalled = true; },
        },
      }),
      (err) => /PRIMARY_GRANT_ERR/.test(err.message) && err.aclRevokeWarning === 'REVOKE_BOOM',
    );
    assert.equal(deletedCalled, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-615 IMP-0342/0353: live AppContainer isolates host env, forwards env/stdinText/logDir, and revokes ACE', { skip: process.platform !== 'win32' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-appc-live-'));
  const logDir = path.join(tmp, 'logs');
  const prevSecret = process.env.DF_TEST_HOST_SECRET;
  process.env.DF_TEST_HOST_SECRET = 'top-secret-host-value-615';
  try {
    const cmdExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    const envRes = await runSandboxedCommand({
      command: cmdExe,
      args: ['/d', '/c', 'set'],
      cwd: tmp,
      workspaceDir: tmp,
      env: { DF_ALLOWED_CHILD: 'ok-val-615' },
      allowedExtraEnvKeys: ['DF_ALLOWED_CHILD'],
      logDir,
      runLabel: 'env-check',
      sandboxMode: 'appcontainer',
      runnerVerified: true,
      permissionLevel: 'P0',
      sandboxActive: true,
      readOnlySafe: true,
      timeoutMs: 15_000,
    });
    assert.equal(envRes.exitCode, 0);
    assert.equal(envRes.aclRevoked, true);
    assert.ok(envRes.stdout.includes('DF_ALLOWED_CHILD=ok-val-615'));
    assert.equal(envRes.stdout.includes('top-secret-host-value-615'), false);
    assert.equal(/DF_APPC_/i.test(envRes.stdout), false);
    assert.ok(envRes.stdoutPath && fs.existsSync(envRes.stdoutPath));
    assert.ok(envRes.stderrPath && fs.existsSync(envRes.stderrPath));

    const stdinRes = await runSandboxedCommand({
      command: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'findstr.exe'),
      args: ['.*'],
      cwd: tmp,
      workspaceDir: tmp,
      stdinText: 'hello-from-stdin-615\r\n',
      sandboxMode: 'appcontainer',
      runnerVerified: true,
      permissionLevel: 'P0',
      sandboxActive: true,
      readOnlySafe: true,
      timeoutMs: 15_000,
    });
    assert.equal(stdinRes.exitCode, 0);
    assert.match(stdinRes.stdout, /hello-from-stdin-615/);
  } finally {
    if (prevSecret === undefined) delete process.env.DF_TEST_HOST_SECRET;
    else process.env.DF_TEST_HOST_SECRET = prevSecret;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
