import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  writeFileAtomicAclSafe,
} from '../src/core/win-safe-io.mjs';
import { isToolDestructiveByPolicy } from '../src/core/tool-auth-policy.mjs';
import {
  SESSION_CAPABILITY_HEADER,
  createLocalSessionSecurity,
  validateSidecarBootstrapSecret,
} from '../src/core/local-session-security.mjs';

test('Z2-013: win-safe-io rejects ADS, device prefixes, reserved names, trailing dots/spaces, and root escape', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-z2-wsio-'));
  try {
    await assert.rejects(() => writeFileAtomicAclSafe(path.join(root, 'a.txt:stream'), 'x', { allowedRoot: root, hardenWindowsAcl: false }), /ADS_PATH_REFUSED/);
    await assert.rejects(() => writeFileAtomicAclSafe('\\\\?\\C:\\temp\\a.txt', 'x', { hardenWindowsAcl: false }), /DEVICE_PREFIX_REFUSED/);
    await assert.rejects(() => writeFileAtomicAclSafe('\\\\.\\pipe\\foo', 'x', { hardenWindowsAcl: false }), /DEVICE_PREFIX_REFUSED/);
    await assert.rejects(() => writeFileAtomicAclSafe(path.join(root, 'CON.txt'), 'x', { allowedRoot: root, hardenWindowsAcl: false }), /RESERVED_DEVICE_NAME_REFUSED/);
    await assert.rejects(() => writeFileAtomicAclSafe(path.join(root, 'NUL'), 'x', { allowedRoot: root, hardenWindowsAcl: false }), /RESERVED_DEVICE_NAME_REFUSED/);
    await assert.rejects(() => writeFileAtomicAclSafe(path.join(root, 'trailing. '), 'x', { allowedRoot: root, hardenWindowsAcl: false }), /TRAILING_DOT_OR_SPACE_REFUSED/);
    await assert.rejects(() => writeFileAtomicAclSafe(path.join(os.tmpdir(), 'outside-z2.txt'), 'x', { allowedRoot: root, hardenWindowsAcl: false }), /PATH_OUTSIDE_ROOT_REFUSED/);

    const okFile = path.join(root, 'ok.txt');
    const r1 = await writeFileAtomicAclSafe(okFile, 'hello', { allowedRoot: root, hardenWindowsAcl: false });
    assert.equal(r1.ok, true);
    await assert.rejects(
      () => writeFileAtomicAclSafe(okFile, 'tampered', { expectedPrevHash: '0'.repeat(64), allowedRoot: root, hardenWindowsAcl: false }),
      /DISPLACED_WRITER_RACE/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Z2-014: isToolDestructiveByPolicy flags arg-gated confirmed-write tools conservatively and respects explicit args', () => {
  assert.equal(isToolDestructiveByPolicy('app_wave_action'), true);
  assert.equal(isToolDestructiveByPolicy('app_create_ai_ticket'), true);
  assert.equal(isToolDestructiveByPolicy('app_workspace_action'), true);
  assert.equal(isToolDestructiveByPolicy('app_fleet_mcp_installer'), true);
  assert.equal(isToolDestructiveByPolicy('app_fleet_mcp_installer', { action: 'inspect' }), false);
  assert.equal(isToolDestructiveByPolicy('app_fleet_mcp_installer', { action: 'apply' }), true);
  assert.equal(isToolDestructiveByPolicy('app_read_log'), false);
});

test('Z2-015 & Z2-017: local-session-security requires Host, drops localhost:5173, enforces bootstrap entropy and one-shot read', () => {
  const now = 1_700_000_000_000;
  const sec = createLocalSessionSecurity({
    ttlMs: 60_000,
    trustedServerOrigin: 'http://127.0.0.1:4300',
    nowFn: () => now,
  });
  const cap = sec.getCapabilityHeaderValue();

  // Z2-015: missing Host header rejected
  const noHost = sec.authorizeLocalRequest({
    headers: {
      [SESSION_CAPABILITY_HEADER]: cap,
      origin: 'http://127.0.0.1:4300',
    },
  });
  assert.equal(noHost.status, 403);
  assert.equal(noHost.code, 'HOST_REJECTED');

  // Z2-015 & Z2-017: localhost:5173 not in default allowedOrigins
  assert.equal(sec.allowedOrigins.includes('http://localhost:5173'), false);
  const badOrigin = sec.authorizeLocalRequest({
    headers: {
      [SESSION_CAPABILITY_HEADER]: cap,
      host: '127.0.0.1:4300',
      origin: 'http://localhost:5173',
    },
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.code, 'ORIGIN_REJECTED');

  // Z2-017: getBootstrapTokenOnce returns token only once
  const first = sec.getBootstrapTokenOnce();
  assert.ok(first);
  assert.equal(sec.getBootstrapTokenOnce(), null);
  assert.equal(sec.consumeBootstrapToken(first).ok, true);

  // Z2-017: weak bootstrapToken rejected
  const weakSec = createLocalSessionSecurity({
    ttlMs: 60_000,
    bootstrapToken: 'a'.repeat(40),
    nowFn: () => now,
  });
  assert.equal(weakSec.getBootstrapTokenOnce(), null);

  // Z2-017: repeated hex rejected by validateSidecarBootstrapSecret + broadened argv check
  assert.equal(validateSidecarBootstrapSecret({ stdinSecret: 'a'.repeat(64) }).ok, false);
  const goodHex = crypto.randomBytes(32).toString('hex');
  assert.equal(validateSidecarBootstrapSecret({ stdinSecret: goodHex }).ok, true);
  assert.equal(validateSidecarBootstrapSecret({ stdinSecret: goodHex, argv: ['--api-key', 'foo'] }).ok, false);
  assert.equal(validateSidecarBootstrapSecret({ stdinSecret: goodHex, argv: ['--token=bar'] }).ok, false);
});
