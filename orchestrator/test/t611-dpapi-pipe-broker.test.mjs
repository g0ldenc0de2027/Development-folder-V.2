import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PIPE_FRAME_BYTES,
  MAX_PIPE_REPLAY_WINDOW,
  createNamedPipeBrokerGuard,
  generateDrEd25519KeyPair,
  reconcileGitCasRef,
  sealSecretEnvelope,
  signDrSnapshotEd25519,
  unsealSecretEnvelope,
  verifyDrSnapshotEd25519,
} from '../src/adapters/credential-broker.mjs';
import { runAdaptersCommand, runAdaptersCommandAsync } from '../src/runtime/cli-subcommands-extra.mjs';

const VALID_USER_SID = 'S-1-5-21-111111111-222222222-333333333-1001';
const VALID_PIPE = '\\\\.\\pipe\\df-control-t611';

test('T-611 IMP-0115: Named Pipe Broker rejects system SIDs, mismatched PID, oversize frames, and replays', () => {
  assert.throws(() => createNamedPipeBrokerGuard({
    pipeName: VALID_PIPE,
    ownerSid: 'S-1-5-18', // LOCAL_SYSTEM forbidden
    expectedClientPid: 4242,
    clientPid: 4242,
  }), /ERR_NAMED_PIPE_POLICY_VIOLATION|policy/i);

  assert.throws(() => createNamedPipeBrokerGuard({
    pipeName: VALID_PIPE,
    ownerSid: VALID_USER_SID,
    expectedClientPid: 4242,
    clientPid: 9999,
  }), /ERR_NAMED_PIPE_POLICY_VIOLATION|policy/i);

  const guard = createNamedPipeBrokerGuard({
    pipeName: VALID_PIPE,
    ownerSid: VALID_USER_SID,
    expectedClientPid: 4242,
    clientPid: 4242,
  });

  // Oversize frame (> 64 KiB) rejected
  assert.throws(() => guard.validateFrame({
    frameBytes: Buffer.alloc(MAX_PIPE_FRAME_BYTES + 1, 0x41),
    requestId: 'req-big',
    seq: 1,
  }), (err) => err?.code === 'ERR_PIPE_FRAME_TOO_LARGE');

  // Valid frame passes
  const ok1 = guard.validateFrame({ requestId: 'req-1', seq: 1, payload: { ping: true } });
  assert.equal(ok1.ok, true);

  // Duplicate requestId rejected
  assert.throws(() => guard.validateFrame({ requestId: 'req-1', seq: 2, payload: {} }),
    (err) => err?.code === 'ERR_PIPE_REPLAY_DETECTED');

  // Non-monotonic seq rejected even with fresh requestId
  assert.throws(() => guard.validateFrame({ requestId: 'req-fresh', seq: 1, payload: {} }),
    (err) => err?.code === 'ERR_PIPE_REPLAY_DETECTED');

  // Replay window bounded at 256 and eviction cannot reopen old seq
  for (let i = 2; i <= MAX_PIPE_REPLAY_WINDOW + 10; i += 1) {
    guard.validateFrame({ requestId: `req-${i}`, seq: i, payload: { i } });
  }
  assert.equal(guard.getState().replayWindowSize, MAX_PIPE_REPLAY_WINDOW);
  assert.throws(() => guard.validateFrame({ requestId: 'req-1', seq: 1, payload: {} }),
    (err) => err?.code === 'ERR_PIPE_REPLAY_DETECTED');
});

test('T-611 IMP-0115: DPAPI/AES secret envelope seals opaquely and round-trips without JSON leak', () => {
  const synthSecret = ['sk', 't611SyntheticBrokerSecretValue999'].join('-');
  const envelopeKey = 't611-envelope-test-key';
  const sealed = sealSecretEnvelope(synthSecret, { envelopeKey });
  assert.equal(JSON.stringify(sealed), '"<dpapi-sealed>"');
  assert.equal(String(sealed), '<dpapi-sealed>');
  assert.equal(sealed.envelope.includes(synthSecret), false);
  assert.equal(unsealSecretEnvelope(sealed, { envelopeKey }), synthSecret);
  assert.throws(() => unsealSecretEnvelope(sealed, { envelopeKey: 'wrong-key' }));

  // Mocked DPAPI path uses stdin-style callback without plaintext in output
  const fakeDpapi = (mode, val) => (mode === 'protect' ? Buffer.from(`PROT:${val}`).toString('base64') : Buffer.from(val, 'base64').toString('utf8').replace(/^PROT:/, ''));
  const dpapiSealed = sealSecretEnvelope(synthSecret, { dpapiExecFn: fakeDpapi });
  assert.equal(dpapiSealed.scheme, 'dpapi:v1');
  assert.equal(JSON.stringify(dpapiSealed), '"<dpapi-sealed>"');
  assert.equal(unsealSecretEnvelope(dpapiSealed, { dpapiExecFn: fakeDpapi }), synthSecret);
});

test('T-611 IMP-0115: CAS git update-ref planner & read-only crash reconciliation', () => {
  const oidA = 'a'.repeat(40);
  const oidB = 'b'.repeat(40);
  const oidC = 'c'.repeat(40);

  const ready = reconcileGitCasRef({ refName: 'refs/heads/main', expectedOldOid: oidA, targetNewOid: oidB, currentOid: oidA });
  assert.equal(ready.status, 'READY_FOR_CAS');
  assert.deepEqual(ready.args, ['update-ref', '--no-deref', 'refs/heads/main', oidB, oidA]);

  // Crash recovery: ref already points to target
  const recovered = reconcileGitCasRef({ refName: 'refs/heads/main', expectedOldOid: oidA, targetNewOid: oidB, currentOid: oidB });
  assert.equal(recovered.status, 'ALREADY_APPLIED');
  assert.equal(recovered.action, 'NOOP_VERIFIED');

  // Conflict: concurrent update or held lock
  assert.equal(reconcileGitCasRef({ refName: 'refs/heads/main', expectedOldOid: oidA, targetNewOid: oidB, currentOid: oidC }).status, 'CAS_CONFLICT');
  assert.equal(reconcileGitCasRef({ refName: 'refs/heads/main', expectedOldOid: oidA, targetNewOid: oidB, currentOid: oidA, lockHeld: true }).status, 'CAS_CONFLICT');

  // Unsafe ref rejected
  assert.throws(() => reconcileGitCasRef({ refName: 'refs/heads/../evil', expectedOldOid: oidA, targetNewOid: oidB, currentOid: oidA }),
    (err) => err?.code === 'ERR_INVALID_GIT_REF');
  assert.throws(() => reconcileGitCasRef({ refName: 'refs/heads/.hidden', expectedOldOid: oidA, targetNewOid: oidB, currentOid: oidA }),
    (err) => err?.code === 'ERR_INVALID_GIT_REF');
  assert.throws(() => reconcileGitCasRef({ refName: 'refs/heads/a.lock/b', expectedOldOid: oidA, targetNewOid: oidB, currentOid: oidA }),
    (err) => err?.code === 'ERR_INVALID_GIT_REF');

  // All-zero deletion rejected without explicit boolean allowDelete: true (including truthy string "false")
  assert.throws(() => reconcileGitCasRef({ refName: 'refs/heads/main', expectedOldOid: oidA, targetNewOid: '0'.repeat(40), currentOid: oidA }),
    (err) => err?.code === 'ERR_GIT_REF_DELETE_BLOCKED');
  assert.throws(() => reconcileGitCasRef({ refName: 'refs/heads/main', expectedOldOid: oidA, targetNewOid: '0'.repeat(40), currentOid: oidA, allowDelete: 'false' }),
    (err) => err?.code === 'ERR_GIT_REF_DELETE_BLOCKED');
  assert.throws(() => reconcileGitCasRef({ refName: 'refs/heads/main', expectedOldOid: oidA, targetNewOid: 'b'.repeat(64), currentOid: oidA }),
    (err) => err?.code === 'ERR_INVALID_GIT_OID');

  // --no-deref enforced
  assert.deepEqual(ready.args, ['update-ref', '--no-deref', 'refs/heads/main', oidB, oidA]);
});

test('T-611 Codex Round 1 locks: missing clientPid, spoofed frameBytes, weak envelopeKey', () => {
  assert.throws(() => createNamedPipeBrokerGuard({
    pipeName: VALID_PIPE,
    ownerSid: VALID_USER_SID,
    expectedClientPid: 4242,
  }), (err) => err?.code === 'ERR_NAMED_PIPE_POLICY_VIOLATION');

  const guard = createNamedPipeBrokerGuard({
    pipeName: VALID_PIPE,
    ownerSid: VALID_USER_SID,
    expectedClientPid: 4242,
    clientPid: 4242,
  });
  assert.throws(() => guard.validateFrame({
    frameBytes: Buffer.from('tiny'),
    requestId: 'req-spoof',
    seq: 1,
    payload: { blob: 'x'.repeat(MAX_PIPE_FRAME_BYTES) },
  }), (err) => err?.code === 'ERR_PIPE_FRAME_TOO_LARGE');

  assert.throws(() => sealSecretEnvelope('secret-value', { envelopeKey: 'short' }),
    (err) => err?.code === 'ERR_DPAPI_KEY_TOO_WEAK');
});

test('T-611 IMP-0115: Ed25519 DR snapshot signer verifies canonical payloads and blocks tampering', () => {
  const { publicKey, privateKey } = generateDrEd25519KeyPair();
  const snapA = { backupId: 'bk-1', files: 42, meta: { b: 2, a: 1 } };
  const snapReordered = { meta: { a: 1, b: 2 }, files: 42, backupId: 'bk-1' };
  const sig = signDrSnapshotEd25519(snapA, privateKey);
  assert.equal(verifyDrSnapshotEd25519(snapReordered, sig, publicKey), true);
  assert.equal(verifyDrSnapshotEd25519({ ...snapA, files: 43 }, sig, publicKey), false);
  assert.equal(verifyDrSnapshotEd25519(snapA, 'not-a-valid-sig', publicKey), false);
});

test('T-611 IMP-0115: runAdaptersCommand exposes live brokerSecurityControls self-check', () => {
  const out = runAdaptersCommand();
  assert.equal(out.ok, true);
  assert.equal(out.conformanceProbeMode, 'requires_async');
  assert.equal(out.brokerSecurityControls.pipeMaxFrameBytes, 65536);
  assert.equal(out.brokerSecurityControls.pipeReplayWindow, 256);
  assert.equal(out.brokerSecurityControls.pipeGuardOk, true);
  assert.equal(out.brokerSecurityControls.casReconcileStatus, 'ALREADY_APPLIED');
  assert.equal(out.brokerSecurityControls.drEd25519Ok, true);
  assert.equal(out.brokerSecurityControls.envelopeSealOk, true);
});

test('T-614 IMP-0343 (DF-F13): runAdaptersCommandAsync genuinely awaits conformance probe fail-closed', async () => {
  const out = await runAdaptersCommandAsync();
  assert.equal(out.ok, true);
  assert.equal(out.conformanceProbeMode, 'live_awaited');
  assert.equal(out.conformanceFailClosedOk, true);
  assert.equal(out.conformanceRunnerReady, true);
});
