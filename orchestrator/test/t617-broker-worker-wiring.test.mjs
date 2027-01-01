import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CredentialBroker } from '../src/adapters/credential-broker.mjs';
import { runSandboxedCommand } from '../src/runtime/process-runner.mjs';

test('T-617 DEBT-027: runSandboxedCommand scrubs raw secrets, injects scoped lease placeholders, redacts outputs/logs, and revokes leases on exit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t617-broker-'));
  const prevApiKey = process.env.OPENAI_API_KEY;
  const hostSecret = `sk-${'hostsecret0123456789abcdef'}`;
  const brokerSecret = `sk-${'brokersecret9876543210fedcba'}`;
  const callerSecret = 'my-caller-raw-secret-value-123';
  process.env.OPENAI_API_KEY = hostSecret;

  const broker = new CredentialBroker({ allowedDomains: ['api.example.invalid'] });
  broker.registerSecret({
    envName: 'DF_BROKERED_TOKEN',
    secretValue: brokerSecret,
    targetDomain: 'api.example.invalid',
    zdrCompliant: true,
  });

  try {
    const script = [
      "console.log(JSON.stringify({",
      "  hasHostKey: Object.prototype.hasOwnProperty.call(process.env, 'OPENAI_API_KEY'),",
      "  hasCallerSecret: Object.prototype.hasOwnProperty.call(process.env, 'TEST_SECRET_TOKEN'),",
      "  hasPreLease: process.env.DF_PRE_LEASE_TOKEN || '',",
      "  brokeredVal: process.env.DF_BROKERED_TOKEN || '',",
      "  safeVar: process.env.DF_SAFE_FLAG || '',",
      "}));",
      `console.error('leak=' + ${JSON.stringify(brokerSecret)});`,
    ].join(' ');

    const res = await runSandboxedCommand({
      command: process.execPath,
      args: ['-e', script],
      cwd: tmpDir,
      env: {
        TEST_SECRET_TOKEN: callerSecret,
        DF_SAFE_FLAG: 'yes-safe',
      },
      logDir: tmpDir,
      runLabel: 't617-broker-run',
      runId: 'run-t617-1',
      credentialBroker: broker,
      runnerVerified: true,
      permissionLevel: 'P1',
      sandboxActive: true,
      readOnlySafe: true,
      useWin32JobObject: false,
      timeoutMs: 15_000,
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.brokeredEnv, true);
    assert.equal(res.outputRedacted, true);

    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.hasHostKey, false);
    assert.equal(parsed.hasCallerSecret, false);
    assert.equal(parsed.safeVar, 'yes-safe');
    assert.match(parsed.brokeredVal, /^__DF_LEASE_[0-9a-f]{16}__$/);
    assert.equal(parsed.brokeredVal.includes(brokerSecret), false);

    // Output & log files redact registered secret
    assert.equal(res.stderr.includes(brokerSecret), false);
    assert.equal(res.stderr.includes('<secret-hidden>'), true);
    const stderrLog = fs.readFileSync(res.stderrPath, 'utf8');
    assert.equal(stderrLog.includes(brokerSecret), false);
    assert.equal(stderrLog.includes('<secret-hidden>'), true);

    // Leases revoked immediately on exit
    assert.equal(broker.leases.size, 0);

    // Default auto-instantiated broker still scrubs raw secrets and preserves pre-issued lease placeholder
    const preLease = '__DF_LEASE_0123456789abcdef__';
    const defaultRes = await runSandboxedCommand({
      command: process.execPath,
      args: ['-e', "console.log(JSON.stringify({ host: !!process.env.OPENAI_API_KEY, pre: process.env.DF_PRE_LEASE_TOKEN || '' })); console.log('ghp' + '_0123456789abcdefghijkl');"],
      cwd: tmpDir,
      env: { DF_PRE_LEASE_TOKEN: preLease },
      runnerVerified: true,
      permissionLevel: 'P1',
      sandboxActive: true,
      readOnlySafe: true,
      useWin32JobObject: false,
      timeoutMs: 15_000,
    });
    assert.equal(defaultRes.exitCode, 0);
    const [line1, line2] = defaultRes.stdout.trim().split(/\r?\n/);
    const defaultParsed = JSON.parse(line1);
    assert.equal(defaultParsed.host, false);
    assert.equal(defaultParsed.pre, preLease);
    assert.equal(line2.includes('ghp' + '_'), false);
    assert.equal(line2, '<secret-hidden>');
  } finally {
    if (prevApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevApiKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
