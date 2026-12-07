import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildWorktreeStackEnv,
  listDaemonCleanupHints,
  SHARED_CAS_ENV_KEYS,
  SUPPORTED_STACKS,
  validateStackCompatibility,
} from '../src/runtime/stack-provisioner.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../..');

test('T-286: stack-profile.v1.schema.json validates required sections and 8 shared CAS keys', () => {
  const schemaPath = path.join(REPO_ROOT, 'config', 'stack-profiles', 'stack-profile.v1.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  for (const key of ['schemaVersion', 'stackId', 'detect', 'mise_tools', 'windows_host_reqs', 'cache_strategy', 'daemon_kill_env', 'egress_allowlist', 'gates', 'package']) {
    assert.ok(schema.required.includes(key), `Missing schema required section: ${key}`);
  }
  assert.equal(SHARED_CAS_ENV_KEYS.length, 8);
  assert.ok(SUPPORTED_STACKS.has('rust-tauri'));
  assert.ok(SUPPORTED_STACKS.has('dotnet-api'));
  assert.ok(SUPPORTED_STACKS.has('py-api'));
});

test('T-286: parallel worktrees share CAS outside worktree while isolating target dirs and daemon suppression env', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't286-cas-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const casRoot = path.join(tmpRoot, 'shared-cas');
  const wtRustA = path.join(tmpRoot, 'wt-rust-a');
  const wtRustB = path.join(tmpRoot, 'wt-rust-b');
  const wtDotnet = path.join(tmpRoot, 'wt-dotnet');
  const wtPy = path.join(tmpRoot, 'wt-py');
  for (const d of [casRoot, wtRustA, wtRustB, wtDotnet, wtPy]) fs.mkdirSync(d, { recursive: true });

  const envA = buildWorktreeStackEnv({ stackId: 'rust-tauri', casRootDir: casRoot, worktreeDir: wtRustA, platform: 'win32' });
  const envB = buildWorktreeStackEnv({ stackId: 'rust-tauri', casRootDir: casRoot, worktreeDir: wtRustB, platform: 'win32' });
  assert.equal(envA.status, 'READY');
  assert.equal(envA.casDirs.CARGO_HOME, envB.casDirs.CARGO_HOME);
  assert.equal(envA.casDirs.SCCACHE_DIR, envB.casDirs.SCCACHE_DIR);
  assert.notEqual(envA.targetDirs.CARGO_TARGET_DIR, envB.targetDirs.CARGO_TARGET_DIR);
  assert.equal(envA.env.CARGO_INCREMENTAL, '0');
  assert.equal(envA.env.PYTHONDONTWRITEBYTECODE, '1');
  assert.equal(envA.env.GOWORK, 'off');

  const envDotnet = buildWorktreeStackEnv({ stackId: 'dotnet-api', casRootDir: casRoot, worktreeDir: wtDotnet, platform: 'win32' });
  assert.ok(envDotnet.daemonKillArgs.includes('/nr:false'));
  assert.ok(listDaemonCleanupHints('dotnet-api').includes('dotnet build-server shutdown'));
  assert.equal(envDotnet.env.GRADLE_OPTS, '-Dorg.gradle.daemon=false');

  const envPy = buildWorktreeStackEnv({ stackId: 'py-api', casRootDir: casRoot, worktreeDir: wtPy, platform: 'win32' });
  assert.ok(envPy.casDirs.UV_CACHE_DIR.startsWith(casRoot));
  assert.ok(envPy.targetDirs.UV_PROJECT_ENVIRONMENT.startsWith(wtPy));

  // Attempting to nest CAS inside a worktree must fail closed
  assert.throws(
    () => buildWorktreeStackEnv({ stackId: 'py-api', casRootDir: path.join(wtPy, 'cas-inside'), worktreeDir: wtPy, platform: 'win32' }),
    /separate from worktreeDir/i,
  );
});

test('T-286: Rule 8 compatibility matrix returns NOT_COVERED on undeclared stacks/lockfiles and BLOCKED_ON_WINDOWS for iOS', () => {
  const undeclared = validateStackCompatibility({
    declaredStacks: ['py-api'],
    detectedStack: 'ruby-rails',
    miseTomlTools: {},
    lockfiles: [],
  });
  assert.equal(undeclared.status, 'NOT_COVERED');

  const mismatchTool = validateStackCompatibility({
    declaredStacks: ['dotnet-api'],
    detectedStack: 'dotnet-api',
    miseTomlTools: {},
    lockfiles: ['packages.lock.json'],
  });
  assert.equal(mismatchTool.status, 'NOT_COVERED');
  assert.equal(mismatchTool.reason, 'MISMATCH_MISE_TOOL');

  // Hardened regressions: reject invalid/wrong version strings, null miseTomlTools, numeric lockfiles, iPhone target, and allow BIOS
  const badVer = validateStackCompatibility({
    declaredStacks: ['py-api'],
    detectedStack: 'py-api',
    miseTomlTools: { python: 'not-a-version', uv: '0' },
    lockfiles: ['uv.lock'],
  });
  assert.equal(badVer.status, 'NOT_COVERED');
  assert.equal(badVer.reason, 'MISMATCH_MISE_TOOL');
  assert.equal(validateStackCompatibility({ declaredStacks: ['py-api'], detectedStack: 'py-api', miseTomlTools: null, lockfiles: [123] }).status, 'NOT_COVERED');

  const iosWin = validateStackCompatibility({
    declaredStacks: ['flutter-app'],
    detectedStack: 'flutter-app',
    miseTomlTools: {},
    lockfiles: ['pubspec.lock'],
    targetPlatform: 'windows',
    targetDevice: 'iPhone',
  });
  assert.equal(iosWin.status, 'BLOCKED_ON_WINDOWS');

  const biosWin = validateStackCompatibility({
    declaredStacks: ['dotnet-api'],
    detectedStack: 'dotnet-api',
    miseTomlTools: { dotnet: '9.0' },
    lockfiles: ['packages.lock.json'],
    targetPlatform: 'windows',
    targetDevice: 'BIOS',
  });
  assert.equal(biosWin.status, 'PASS');

  const valid = validateStackCompatibility({
    declaredStacks: ['dotnet-api'],
    detectedStack: 'dotnet-api',
    miseTomlTools: { dotnet: '9.0' },
    lockfiles: ['C:\\proj\\PACKAGES.LOCK.JSON'],
    targetPlatform: 'windows',
  });
  assert.equal(valid.status, 'PASS');
});
