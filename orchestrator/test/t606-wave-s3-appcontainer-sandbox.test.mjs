import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  APPCONTAINER_CAPABILITY_KEYS,
  intersectCapabilities,
  probeAppContainerSandbox,
  resolveAppContainerCapabilities,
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
  assert.deepEqual(p3.capabilitySids, ['S-1-15-3-3']);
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
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
