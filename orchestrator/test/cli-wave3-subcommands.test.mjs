import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from '../src/cli.mjs';

test('T-546: Wave 3 read-only CLI commands (adapters, context-map, merge-train, telemetry-audit) return ok', () => {
  const ad = runCli(['adapters', '--json']);
  assert.equal(ad.exitCode, 0);
  assert.equal(ad.data.command, 'adapters');
  assert.equal(ad.data.ok, true);
  assert.equal(ad.data.channelsCount, 9);
  assert.equal(ad.data.ssrfBlocksMetadata, true);
  assert.equal(ad.data.a2aReady, true);
  assert.equal(ad.data.confirmationPolicySample.decision, 'CONFIRM');
  assert.equal(ad.data.confirmationPolicySample.reason, 'HIGH_RISK_ACTION');

  const cm = runCli(['context-map', '--json']);
  assert.equal(cm.exitCode, 0);
  assert.equal(cm.data.command, 'context-map');
  assert.equal(cm.data.ok, true);
  assert.equal(cm.data.contractsLockValid, true);

  const mt = runCli(['merge-train', '--json']);
  assert.equal(mt.exitCode, 0);
  assert.equal(mt.data.command, 'merge-train');
  assert.equal(mt.data.ok, true);
  assert.equal(mt.data.trailerRoundtripOk, true);

  const ta = runCli(['telemetry-audit', '--json']);
  assert.equal(ta.exitCode, 0);
  assert.equal(ta.data.command, 'telemetry-audit');
  assert.equal(ta.data.ok, true);
  assert.equal(ta.data.correlationFieldsCount, 7);
});
