import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/cli.mjs';
import { ArbiterLedger } from '../src/ledger/state-machine.mjs';
import { writeSetsOverlap } from '../src/scheduler/dag-scheduler.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

test('T-545: dag-scheduler writeSetsOverlap preserves boolean parity via state-machine-helpers', () => {
  assert.equal(writeSetsOverlap(['src/a.mjs'], ['src/b.mjs']), false);
  assert.equal(writeSetsOverlap(['src/'], ['src/a.mjs']), true);
  assert.equal(writeSetsOverlap(['src/*.mjs'], ['src/sub/file.mjs']), true);
  assert.equal(writeSetsOverlap([], ['src/a.mjs']), false);
});

test('T-545: new Wave 2 CLI commands (guards, isolation, plan-wave, verify-vault) run cleanly uninitialized', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t545-cli-'));
  try {
    const dbPath = path.join(tmp, 'missing-runtime.sqlite');
    const g = runCli(['guards', '--db', dbPath, '--json']);
    assert.equal(g.exitCode, 0);
    assert.equal(g.data.command, 'guards');
    assert.equal(g.data.ok, true);
    assert.equal(g.data.rulesCatalogCount, 12);
    assert.equal(g.data.initialized, false);

    const gTrig = runCli(['guards', '--db', dbPath, '--error-count', '5', '--json']);
    assert.equal(gTrig.exitCode, 2);
    assert.equal(gTrig.data.ok, false);
    assert.equal(gTrig.data.stopRules.stopTriggered, true);

    const iso = runCli(['isolation', '--project-root', REPO_ROOT, '--task-id', 'T-545', '--json']);
    assert.equal(iso.exitCode, 0);
    assert.equal(iso.data.command, 'isolation');
    assert.equal(iso.data.ok, true);
    assert.equal(iso.data.memGuardDeniesUnverifiedWorker, true);
    assert.equal(iso.data.isolationProfile.failClosed, true);

    const pw = runCli(['plan-wave', '--db', dbPath, '--json']);
    assert.equal(pw.exitCode, 0);
    assert.equal(pw.data.command, 'plan-wave');
    assert.equal(pw.data.ok, true);
    assert.equal(pw.data.pendingTaskCount, 0);

    const vv = runCli(['verify-vault', '--project-root', REPO_ROOT, '--json']);
    assert.equal(vv.exitCode, 0);
    assert.equal(vv.data.command, 'verify-vault');
    assert.equal(vv.data.ok, true);
    assert.equal(vv.data.protectedPatternActive, true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('T-545: guards, plan-wave, and doctor run cleanly against initialized ARBITER SQLite ledger', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t545-db-'));
  try {
    const dbPath = path.join(tmp, 'runtime.sqlite');
    const ledger = new ArbiterLedger(dbPath);
    ledger.close();

    const g = runCli(['guards', '--db', dbPath, '--json']);
    assert.equal(g.exitCode, 0);
    assert.equal(g.data.initialized, true);

    const pw = runCli(['plan-wave', '--db', dbPath, '--max-slots', '2', '--json']);
    assert.equal(pw.exitCode, 0);
    assert.equal(pw.data.initialized, true);

    const doc = runCli(['doctor', '--db', dbPath, '--json']);
    assert.equal(doc.exitCode, 0);
    assert.ok(doc.data.guards && doc.data.guards.totalRulesChecked === 12);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('T-602: cli-subcommands.mjs contains zero typeof === function readiness checks', async () => {
  const src = await fs.readFile(path.resolve(HERE, '../src/runtime/cli-subcommands.mjs'), 'utf8');
  assert.equal(/typeof\s+[A-Za-z0-9_$.]+\s*===\s*['"]function['"]/.test(src), false);
});
