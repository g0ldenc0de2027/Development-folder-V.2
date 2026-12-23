import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ArbiterLedger } from '../src/ledger/state-machine.mjs';
import { defaultCheckWorktreeEffect, parseJsonArrayStrict } from '../src/ledger/state-machine-helpers.mjs';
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
