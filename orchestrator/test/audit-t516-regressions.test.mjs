import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ArbiterLedger } from '../src/ledger/state-machine.mjs';
import { defaultCheckWorktreeEffect, parseJsonArrayStrict, verifyPidStartTimeStatus } from '../src/ledger/state-machine-helpers.mjs';
import { BugOutbox } from '../src/verify/sealed-vault.mjs';

test('T-516 CDX-001: STARTING without PID does not prove zero effect', () => {
  const res = defaultCheckWorktreeEffect({ task_id: 'T-1' }, { state: 'STARTING', os_pid: null });
  assert.equal(res.noEffectProven, false);
  assert.equal(res.reason, 'STARTING_WITHOUT_PID_REQUIRES_EFFECT_AUDIT');
});

test('T-516 CDX-002: acquireCoordinatorLease refuses stealing unexpired lease from another principal', () => {
  const ledger = new ArbiterLedger(':memory:', { allowMemory: true });
  try {
    const now = '2026-12-23T12:00:00.000Z';
    const l1 = ledger.acquireCoordinatorLease({ principalId: 'coord-a', bootId: 'boot-1', ttlSec: 120, nowUtc: now });
    assert.equal(l1.principal_id, 'coord-a');

    assert.throws(
      () => ledger.acquireCoordinatorLease({ principalId: 'coord-b', bootId: 'boot-2', ttlSec: 60, nowUtc: '2026-12-23T12:00:30.000Z' }),
      { code: 'ERR_COORDINATOR_LEASE_HELD' },
    );

    // Same principal can re-acquire cleanly
    const lSame = ledger.acquireCoordinatorLease({ principalId: 'coord-a', bootId: 'boot-1', ttlSec: 120, nowUtc: '2026-12-23T12:00:30.000Z' });
    assert.equal(lSame.principal_id, 'coord-a');

    // After expiry, another principal can take over
    const lExp = ledger.acquireCoordinatorLease({ principalId: 'coord-b', bootId: 'boot-2', ttlSec: 60, nowUtc: '2026-12-23T12:05:00.000Z' });
    assert.equal(lExp.principal_id, 'coord-b');

    // Explicit forceTakeover succeeds even while unexpired
    const lForce = ledger.acquireCoordinatorLease({ principalId: 'coord-c', bootId: 'boot-3', ttlSec: 60, forceTakeover: true, nowUtc: '2026-12-23T12:05:10.000Z' });
    assert.equal(lForce.principal_id, 'coord-c');
  } finally {
    ledger.close();
  }
});

test('T-516 CDX-003: parseJsonArrayStrict fails closed on corrupt JSON or non-array', () => {
  assert.deepEqual(parseJsonArrayStrict('["a","b"]', 'ws'), ['a', 'b']);
  assert.deepEqual(parseJsonArrayStrict('', 'ws'), []);
  assert.deepEqual(parseJsonArrayStrict(null, 'ws'), []);
  assert.throws(() => parseJsonArrayStrict('{bad', 'write_set_json'), { code: 'ERR_CORRUPT_LEDGER_JSON' });
  assert.throws(() => parseJsonArrayStrict('{"a":1}', 'write_set_json'), { code: 'ERR_CORRUPT_LEDGER_JSON' });
});

test('T-516 CDX-004: BugOutbox.isReleaseBlocked fails closed when VERIFIED_CLOSED P0 lacks valid mergeResultSha', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't516-bug-'));
  const file = path.join(dir, 'bugs.json');
  try {
    const bugId = '11111111-2222-3333-4444-555555555555';
    fs.writeFileSync(file, JSON.stringify([
      { id: bugId, severity: 'P0', status: 'VERIFIED_CLOSED' },
    ]), 'utf8');
    const obMissing = new BugOutbox({ persistFile: file });
    assert.equal(obMissing.isReleaseBlocked(), true);

    fs.writeFileSync(file, JSON.stringify([
      { id: bugId, severity: 'P0', status: 'VERIFIED_CLOSED', mergeResultSha: '0'.repeat(40) },
    ]), 'utf8');
    const obZero = new BugOutbox({ persistFile: file });
    assert.equal(obZero.isReleaseBlocked(), true);

    fs.writeFileSync(file, JSON.stringify([
      { id: bugId, severity: 'P0', status: 'VERIFIED_CLOSED', mergeResultSha: 'a'.repeat(40) },
    ]), 'utf8');
    const obValid = new BugOutbox({ persistFile: file });
    assert.equal(obValid.isReleaseBlocked(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T-522 M2-P1-06 / A3-R-001: required write_set_json rejects empty string & tri-state PID distinguishes UNAVAILABLE from MISMATCH', () => {
  assert.throws(() => parseJsonArrayStrict('', 'write_set_json', { required: true }), { code: 'ERR_CORRUPT_LEDGER_JSON' });
  assert.throws(() => parseJsonArrayStrict('   ', 'write_set_json', { required: true }), { code: 'ERR_CORRUPT_LEDGER_JSON' });
  assert.throws(() => parseJsonArrayStrict(null, 'write_set_json', { required: true }), { code: 'ERR_CORRUPT_LEDGER_JSON' });

  const recorded = '2026-12-23T12:00:00.000Z';
  assert.equal(verifyPidStartTimeStatus({ os_pid: 123, os_pid_start_utc: null }).status, 'INVALID_METADATA');
  assert.equal(verifyPidStartTimeStatus({ os_pid: 123, os_pid_start_utc: recorded }, () => null).status, 'UNAVAILABLE');
  assert.equal(verifyPidStartTimeStatus({ os_pid: 123, os_pid_start_utc: recorded }, () => '2026-12-23T12:00:00.500Z').status, 'MATCH');
  assert.equal(verifyPidStartTimeStatus({ os_pid: 123, os_pid_start_utc: recorded }, () => '2026-12-23T12:05:00.000Z').status, 'MISMATCH');

  const ledger = new ArbiterLedger(':memory:', { allowMemory: true });
  try {
    ledger.db.prepare(`
      INSERT INTO tasks (task_id, project_id, title, tier, risk_profile, data_class, autonomy_mode, spec_epoch, rules_pin, kb_pin_json, write_set_json, deny_set_json, task_packet_json, lifecycle_state, base_sha, budget_cap_usd, created_at_utc, updated_at_utc)
      VALUES ('T-BAD', 'proj', 'Bad WS', 'C2', 'Standard', 'INTERNAL', 'A2', 'e1', 'r1', '{}', '', '[]', '{}', 'RUNNING', 'abc', 1.0, '2026-12-23T12:00:00.000Z', '2026-12-23T12:00:00.000Z')
    `).run();
    assert.throws(() => ledger.checkWriteSetCollision('proj', ['a.js']), { code: 'ERR_CORRUPT_LEDGER_JSON' });
  } finally {
    ledger.close();
  }
});

test('T-522 CDX-010 / A3-R-001: reconcileOnBoot runs PID probe outside write tx and logs PID_START_TIME_UNAVAILABLE', () => {
  const ledger = new ArbiterLedger(':memory:', { allowMemory: true });
  try {
    ledger.db.prepare(`
      INSERT INTO tasks (task_id, project_id, title, tier, risk_profile, data_class, autonomy_mode, spec_epoch, rules_pin, kb_pin_json, write_set_json, deny_set_json, task_packet_json, lifecycle_state, base_sha, budget_cap_usd, created_at_utc, updated_at_utc)
      VALUES ('T-REC', 'proj', 'Rec', 'C2', 'Standard', 'INTERNAL', 'A2', 'e1', 'r1', '{}', '["a.js"]', '[]', '{}', 'RUNNING', 'abc', 1.0, '2026-12-23T12:00:00.000Z', '2026-12-23T12:00:00.000Z')
    `).run();
    ledger.db.prepare(`
      INSERT INTO assignments (assignment_id, task_id, revision_no, provider_id, model_id, channel, auth_mode_actual, fencing_token, lease_epoch, status, routing_reason, started_at_utc)
      VALUES ('asgn-1', 'T-REC', 1, 'p', 'm', 'API', 'subscription', 'tok-1', 1, 'ACTIVE', 'test', '2026-12-23T12:00:00.000Z')
    `).run();
    ledger.db.prepare(`
      INSERT INTO runs (run_id, assignment_id, task_id, provider_id, model_id, channel, state, os_pid, os_pid_start_utc, boot_id, stdout_log_path, stderr_log_path, last_progress_utc, last_probe_utc, created_at_utc)
      VALUES ('run-1', 'asgn-1', 'T-REC', 'p', 'm', 'API', 'RUNNING', 4242, '2026-12-23T12:00:00.000Z', 'boot-1', 'out.log', 'err.log', '2026-12-23T12:00:00.000Z', '2026-12-23T12:00:00.000Z', '2026-12-23T12:00:00.000Z')
    `).run();

    let txActiveDuringProbe = null;
    ledger.reconcileOnBoot({
      currentBootId: 'boot-1',
      isProcessAliveFn: () => {
        // If we are outside withImmediateTx, starting a nested BEGIN IMMEDIATE/ROLLBACK succeeds.
        ledger.db.exec('BEGIN IMMEDIATE');
        txActiveDuringProbe = false;
        ledger.db.exec('ROLLBACK');
        return true;
      },
      verifyPidStartTimeFn: () => ({ status: 'UNAVAILABLE' }),
      nowUtc: '2026-12-23T12:01:00.000Z',
    });

    assert.equal(txActiveDuringProbe, false, 'External PID probe must run outside SQLite write transaction');
    const runRow = ledger.db.prepare("SELECT state, error_code FROM runs WHERE run_id = 'run-1'").get();
    assert.equal(runRow.state, 'UNKNOWN_PROCESS');
    assert.equal(runRow.error_code, 'PID_START_TIME_UNAVAILABLE');
  } finally {
    ledger.close();
  }
});
