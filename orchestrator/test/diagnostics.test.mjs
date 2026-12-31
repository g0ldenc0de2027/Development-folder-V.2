import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runCli } from '../src/cli.mjs';
import { ArbiterLedger } from '../src/ledger/state-machine.mjs';

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test.after(async () => {
  for (const dir of tempDirs) {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch (err) {
    void err;
  }
  }
});

test('Wave 4 doctor: missing DB reports not_initialized and creates zero files (P1-12)', () => {
  const dir = makeTempDir('df-orch-doc-missing-');
  const missingDb = path.join(dir, 'nested', 'runtime.sqlite');
  const res = runCli(['doctor', '--db', missingDb, '--json']);
  assert.equal(res.exitCode, 0);
  assert.equal(res.data.status, 'not_initialized');
  assert.equal(res.data.initialized, false);
  assert.equal(fs.existsSync(path.dirname(missingDb)), false);
});

test('Wave 4 doctor: healthy initialized ledger reports status=healthy and passes SQLite + hash-chain checks', () => {
  const dir = makeTempDir('df-orch-doc-healthy-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const initRes = runCli(['init', '--db', dbPath, '--json']);
  assert.equal(initRes.exitCode, 0);

  const docRes = runCli(['doctor', '--db', dbPath, '--json']);
  assert.equal(docRes.exitCode, 0);
  assert.equal(docRes.data.status, 'healthy');
  assert.equal(docRes.data.sqliteIntegrityOk, true);
  assert.equal(docRes.data.journalMode, 'wal');
  assert.equal(docRes.data.hashChain.valid, true);
  assert.deepEqual(docRes.data.findings, []);
});

test('Wave 4 doctor: expired ISSUED permit surfaces degraded verdict with actionable remediation', () => {
  const dir = makeTempDir('df-orch-doc-degraded-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  ledger.db.prepare(`
    INSERT INTO permits (permit_id, operation_key, project_id, card_hash, nonce, state, expires_utc, created_at_utc)
    VALUES ('p-1', 'op-1', 'proj-1', 'sha-1', 'n-1', 'ISSUED', '2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z')
  `).run();
  ledger.close();

  const docRes = runCli(['doctor', '--db', dbPath, '--json']);
  assert.equal(docRes.exitCode, 0);
  assert.equal(docRes.data.status, 'degraded');
  assert.equal(docRes.data.metrics.expiredIssuedPermitsCount, 1);
  assert.ok(docRes.data.findings.some((f) => f.code === 'ARBITER_EXPIRED_ISSUED_PERMITS'));
});

test('Wave 4 doctor: tampered event hash-chain returns status=corrupt and exitCode=2', () => {
  const dir = makeTempDir('df-orch-doc-corrupt-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  ledger.enqueueTask({
    taskId: 'T-DOC-1',
    projectId: 'proj-doc',
    title: 'Check tamper',
    baseSha: '0'.repeat(40),
  });
  ledger.close();

  const rawDb = new DatabaseSync(dbPath);
  rawDb.prepare("UPDATE events SET payload_json = '{\"tampered\":true}' WHERE seq = 1").run();
  rawDb.close();

  const docRes = runCli(['doctor', '--db', dbPath, '--json']);
  assert.equal(docRes.exitCode, 2);
  assert.equal(docRes.data.status, 'corrupt');
  assert.equal(docRes.data.hashChain.valid, false);
  assert.ok(docRes.data.findings.some((f) => f.code === 'ARBITER_HASH_CHAIN_BROKEN'));
});
