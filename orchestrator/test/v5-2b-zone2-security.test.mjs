import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildAppContainerEnv,
  resolveAppContainerCapabilities,
  resolveTrustedPwshExe,
  runInWindowsAppContainer,
} from '../src/runtime/appcontainer-sandbox.mjs';
import { buildHygieneEnv } from '../src/runtime/job-object.mjs';
import {
  CredentialBroker,
  sealSecretEnvelope,
  unsealSecretEnvelope,
} from '../src/adapters/credential-broker.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

test('Z2-002 & Z2-011: buildHygieneEnv strips sensitive/blocked keys from both baseEnv and extraEnv; win32-job-runner passes explicit env block', () => {
  const clean = buildHygieneEnv(
    {
      PATH: process.env.PATH,
      OPENAI_API_KEY: 'fixture-base-openai',
      ANTHROPIC_API_KEY: 'fixture-ant-base',
      DOCKER_AUTH_CONFIG: '{"auths":{}}',
      DATABASE_URL: 'postgres://u:p@h/db',
      NODE_OPTIONS: '--require evil.js',
      AWS_ACCESS_KEY_ID: 'fixture-aws-key-id',
      GITHUB_TOKEN_FILE: '/tmp/tok',
      MY_SAFE_FLAG: 'keep-me',
    },
    {
      GIT_ASKPASS: 'evil.exe',
      GH_TOKEN: 'fixture-gh-extra',
      NODE_OPTIONS: '--inspect',
      OPENAI_API_KEY: 'fixture-extra-openai',
      EXTRA_SAFE: '1',
    },
  );
  assert.equal(clean.OPENAI_API_KEY, undefined);
  assert.equal(clean.ANTHROPIC_API_KEY, undefined);
  assert.equal(clean.DOCKER_AUTH_CONFIG, undefined);
  assert.equal(clean.DATABASE_URL, undefined);
  assert.equal(clean.NODE_OPTIONS, undefined);
  assert.equal(clean.AWS_ACCESS_KEY_ID, undefined);
  assert.equal(clean.GITHUB_TOKEN_FILE, undefined);
  assert.equal(clean.GIT_ASKPASS, undefined);
  assert.equal(clean.GH_TOKEN, undefined);
  assert.equal(clean.MY_SAFE_FLAG, 'keep-me');
  assert.equal(clean.EXTRA_SAFE, '1');

  const runnerPs1 = fs.readFileSync(
    path.join(REPO_ROOT, 'orchestrator/src/runtime/win32/win32-job-runner.ps1'),
    'utf8',
  );
  assert.match(runnerPs1, /BuildEnvBlock/);
  assert.match(runnerPs1, /DF_JOB_ENV_JSON/);
  assert.equal(/CreateProcess\([^)]*IntPtr\.Zero,\s*string\.IsNullOrEmpty/.test(runnerPs1), false);
});

test('Z2-003, Z2-006, Z2-007, Z2-008, Z2-009, Z2-010, Z2-018: AppContainer hardening', async () => {
  // Z2-003: extraEnv cannot bypass allowlist or override OS/loader keys
  const env = buildAppContainerEnv(
    { SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32', TEMP: 'C:\\Temp' },
    {
      NODE_OPTIONS: '--require evil.js',
      CUSTOM_SECRET: 'leak',
      PATH: 'C:\\Evil',
      SystemRoot: 'C:\\EvilRoot',
      ComSpec: 'C:\\Evil\\cmd.exe',
      LOCALAPPDATA: 'C:\\EvilLocal',
      TEMP: 'C:\\SafeOverrideTemp',
    },
  );
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.CUSTOM_SECRET, undefined);
  assert.equal(env.SystemRoot, 'C:\\Windows');
  assert.notEqual(env.PATH, 'C:\\Evil');
  assert.equal(env.ComSpec, undefined);
  assert.equal(env.LOCALAPPDATA, undefined);
  assert.equal(env.TEMP, 'C:\\SafeOverrideTemp');

  // Z2-006: resolveTrustedPwshExe returns absolute path on win32
  const pwsh = resolveTrustedPwshExe();
  if (process.platform === 'win32') assert.equal(path.isAbsolute(pwsh), true);

  // Z2-007: networkLoopback never maps to S-1-15-3-3 LAN SID
  const caps = resolveAppContainerCapabilities({
    permissionLevel: 'P2',
    requested: { workspaceRead: true, networkLoopback: true },
  });
  assert.equal(caps.capabilitySids.includes('S-1-15-3-3'), false);

  // Z2-008 & Z2-018 in runner PS1
  const appcPs1 = fs.readFileSync(
    path.join(REPO_ROOT, 'orchestrator/src/runtime/win32/win32-appcontainer-runner.ps1'),
    'utf8',
  );
  assert.match(appcPs1, /PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY/);
  assert.match(appcPs1, /PROCESS_CREATION_CHILD_PROCESS_RESTRICTED/);
  assert.match(appcPs1, /PROFILE_COLLISION_EPHEMERAL/);

  // Z2-018: long profile name preserves full random nonce at prefix (verified via live runInWindowsAppContainer _deps)
  const seenProfiles = [];
  for (let i = 0; i < 2; i += 1) {
    await runInWindowsAppContainer({
      command: 'cmd.exe',
      args: ['/c', 'echo', 'ok'],
      profileName: 'x'.repeat(200),
      ephemeralProfile: true,
      _deps: {
        ensureProfile: async (prof) => { seenProfiles.push(prof); return 'S-1-15-2-1-9'; },
        grantAcl: async () => {},
        revokeAcl: async () => ({ ok: true }),
        runProcess: async () => ({ Ok: true, ExitCode: 0 }),
        deleteProfile: async () => {},
      },
    });
  }
  assert.equal(seenProfiles[0].length, 64);
  assert.notEqual(seenProfiles[0], seenProfiles[1]);
  assert.match(seenProfiles[0], /^DfV2\.[0-9a-f]{12}\.\d+\./);

  // Z2-010: rawCommandLine rejected by default
  await assert.rejects(
    () => runInWindowsAppContainer({
      command: 'cmd.exe',
      rawCommandLine: 'cmd.exe /c whoami',
      _deps: {
        ensureProfile: async () => 'S-1-15-2-1-2',
        grantAcl: async () => {},
        revokeAcl: async () => ({ ok: true }),
        runProcess: async () => ({ Ok: true, ExitCode: 0 }),
        deleteProfile: async () => {},
      },
    }),
    (err) => err?.code === 'ERR_RAW_CMDLINE_FORBIDDEN',
  );

  // Z2-009: workspaceDir outside allowedWorkspaceRoot rejected & deleteProfile failure surfaced
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-z2-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'df-z2-out-'));
  try {
    await assert.rejects(
      () => runInWindowsAppContainer({
        command: 'cmd.exe',
        args: ['/c', 'echo', 'ok'],
        workspaceDir: outside,
        allowedWorkspaceRoot: root,
        _deps: {
          ensureProfile: async () => 'S-1-15-2-1-3',
          grantAcl: async () => { throw new Error('SHOULD_NOT_GRANT'); },
          revokeAcl: async () => ({ ok: true }),
          runProcess: async () => ({ Ok: true, ExitCode: 0 }),
          deleteProfile: async () => {},
        },
      }),
      (err) => err?.code === 'ERR_WORKSPACE_OUTSIDE_ROOT',
    );

    const inside = path.join(root, 'ws');
    fs.mkdirSync(inside);
    const delRes = await runInWindowsAppContainer({
      command: 'cmd.exe',
      args: ['/c', 'echo', 'ok'],
      workspaceDir: inside,
      allowedWorkspaceRoot: root,
      capabilities: { workspaceRead: true, processSpawn: false },
      _deps: {
        ensureProfile: async () => 'S-1-15-2-1-4',
        grantAcl: async () => {},
        revokeAcl: async () => ({ ok: true }),
        runProcess: async (vars) => {
          assert.equal(vars.DF_APPC_ALLOW_SPAWN, '0');
          return { Ok: true, ExitCode: 0, Stdout: 'ok' };
        },
        deleteProfile: async () => { throw new Error('DEL_FAIL_TEST'); },
      },
    });
    assert.equal(delRes.profileDeleted, false);
    assert.match(delRes.profileDeleteWarning, /DEL_FAIL_TEST/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('Z2-004, Z2-005, Z2-012, Z2-016: CredentialBroker env scrub, egress header lock, multi-pass DLP, base64 entropy, scrypt envelope', async () => {
  const broker = new CredentialBroker({
    allowedDomains: ['api.example.com'],
    lookupFn: async () => [{ address: '93.184.216.34' }],
  });
  const canary = 'canary-super-secret-value-z2-98765';
  broker.registerSecret({
    envName: 'CANARY_KEY',
    secretValue: canary,
    targetDomain: 'api.example.com',
    zdrCompliant: true,
  });

  // Z2-004: non-$-anchored sensitive keys scrubbed
  const leased = broker.issueChildLeaseEnv({
    AWS_ACCESS_KEY_ID: 'fixture-aws-id',
    DOCKER_AUTH_CONFIG: 'secret-docker',
    GITHUB_TOKEN_FILE: '/path/to/tok',
    MY_API_KEY_BACKUP: 'bak',
    AWS_SECRET_ACCESS_KEY_V2: 'v2',
    SAFE_VAR: 'visible',
  });
  assert.equal(leased.AWS_ACCESS_KEY_ID, undefined);
  assert.equal(leased.DOCKER_AUTH_CONFIG, undefined);
  assert.equal(leased.GITHUB_TOKEN_FILE, undefined);
  assert.equal(leased.MY_API_KEY_BACKUP, undefined);
  assert.equal(leased.AWS_SECRET_ACCESS_KEY_V2, undefined);
  assert.equal(leased.SAFE_VAR, 'visible');

  // Z2-012: double URL-encoded secret caught by DLP
  const doubleEncoded = encodeURIComponent(encodeURIComponent(canary));
  assert.throws(() => broker.scanOutboundDlp(doubleEncoded), (e) => e?.code === 'ERR_DLP_RAW_SECRET_LEAK');

  // Z2-016: high-entropy standard base64 with + and / caught by DLP
  const b64Blob = ['aB+cD/eF+gH', 'iJ+kL/mN+oP', 'qR+sT/uV+wX/yZ012345=='].join('/');
  assert.throws(() => broker.scanOutboundDlp(b64Blob), (e) => e?.code === 'ERR_DLP_HIGH_ENTROPY_BLOCKED');

  // Z2-016: aes256gcm:v2 salted scrypt envelope differs across seals and round-trips
  const envKey = crypto.randomBytes(24).toString('hex');
  const s1 = sealSecretEnvelope(canary, { envelopeKey: envKey });
  const s2 = sealSecretEnvelope(canary, { envelopeKey: envKey });
  assert.equal(s1.scheme, 'aes256gcm:v2');
  assert.notEqual(s1.envelope, s2.envelope);
  assert.equal(unsealSecretEnvelope(s1, { envelopeKey: envKey }), canary);

  // Z2-005: proxy rejects client x-df-channel: LOCAL override and enforces server-bound dataClass
  const port = await broker.startEgressProxy({
    bindChannel: 'API',
    bindDataClass: 'NDA',
    forwardUpstream: false,
  });
  try {
    const auth = broker.getProxyAuthToken();
    const resLocal = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: {
        'x-df-proxy-auth': auth,
        'x-df-target-url': 'http://127.0.0.1:9999/secret',
        'x-df-channel': 'LOCAL',
      },
      body: '{}',
    });
    assert.equal(resLocal.status, 403);
    const bodyLocal = await resLocal.json();
    assert.equal(bodyLocal.code, 'ERR_CLIENT_CHANNEL_OVERRIDE_FORBIDDEN');

    const resDowngrade = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: {
        'x-df-proxy-auth': auth,
        'x-df-target-url': 'https://api.example.com/v1',
        'x-df-data-class': 'PUBLIC',
      },
      body: '{}',
    });
    // Non-ZDR domain (no lease => zdrCompliant=false) must STILL be blocked because server bound NDA
    assert.equal(resDowngrade.status, 403);
    const bodyDown = await resDowngrade.json();
    assert.equal(bodyDown.code, 'ERR_ZDR_REQUIRED_FAIL_CLOSED');
  } finally {
    await broker.stopEgressProxy();
  }
});
