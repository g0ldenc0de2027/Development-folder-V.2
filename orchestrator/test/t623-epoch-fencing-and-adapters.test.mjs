import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ArbiterError } from '../src/ledger/db.mjs';
import { ArbiterLedger } from '../src/ledger/state-machine.mjs';
import { ApiGateway } from '../src/adapters/api-gateway.mjs';
import { McpHub } from '../src/adapters/mcp-hub.mjs';

const tempDirs = [];

function makeTempDb(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return path.join(dir, 'runtime.sqlite');
}

test.after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T-623 O-1: beginPreSpawnRun rejects stale coordinator lease_epoch after takeover', () => {
  const ledger = new ArbiterLedger(makeTempDb('t623-epoch-begin-'));
  try {
    ledger.acquireCoordinatorLease({ principalId: 'coord-a', bootId: 'boot-1', pid: 101, nowUtc: '2027-01-02T10:00:00Z' });
    ledger.createWave({ waveId: 'wave-1', projectId: 'proj-1', repoRoot: 'C:/repo', budgetCapUsd: 10 });
    ledger.enqueueTask({
      taskId: 'T-1',
      waveId: 'wave-1',
      projectId: 'proj-1',
      title: 'Test epoch fencing on beginPreSpawnRun',
      acceptanceCriteria: 'ok',
      writeSet: ['src/a.mjs'],
      baseSha: '0'.repeat(40),
    });
    const leased = ledger.leaseTask({
      taskId: 'T-1',
      providerId: 'codex',
      modelId: 'gpt-6.3-astra',
      channel: 'CLI',
      nowUtc: '2027-01-02T10:00:05Z',
    });
    assert.equal(Number(leased.assignment.lease_epoch), 1);

    const leaseB = ledger.acquireCoordinatorLease({
      principalId: 'coord-b',
      bootId: 'boot-2',
      pid: 202,
      forceTakeover: true,
      nowUtc: '2027-01-02T10:00:10Z',
    });
    assert.equal(Number(leaseB.lease_epoch), 2);

    assert.throws(
      () => ledger.beginPreSpawnRun({
        taskId: 'T-1',
        assignmentId: leased.assignment.assignment_id,
        fencingToken: leased.fencingToken,
        stdoutLogPath: 'out.log',
        stderrLogPath: 'err.log',
        bootId: 'boot-1',
        nowUtc: '2027-01-02T10:00:11Z',
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_STALE_LEASE_EPOCH' && err.statusCode === 409,
    );
    assert.equal(ledger.getTask('T-1').lifecycle_state, 'LEASED');
  } finally {
    ledger.close();
  }
});

test('T-623 O-1: completeRun rejects stale coordinator lease_epoch and leaves task/run untouched', () => {
  const ledger = new ArbiterLedger(makeTempDb('t623-epoch-complete-'));
  try {
    ledger.acquireCoordinatorLease({ principalId: 'coord-a', bootId: 'boot-1', pid: 101, nowUtc: '2027-01-02T10:00:00Z' });
    ledger.createWave({ waveId: 'wave-2', projectId: 'proj-2', repoRoot: 'C:/repo', budgetCapUsd: 10 });
    ledger.enqueueTask({
      taskId: 'T-2',
      waveId: 'wave-2',
      projectId: 'proj-2',
      title: 'Test epoch fencing on completeRun',
      acceptanceCriteria: 'ok',
      writeSet: ['src/b.mjs'],
      baseSha: '0'.repeat(40),
    });
    const leased = ledger.leaseTask({
      taskId: 'T-2',
      providerId: 'codex',
      modelId: 'gpt-6.3-astra',
      channel: 'CLI',
      nowUtc: '2027-01-02T10:00:05Z',
    });
    const started = ledger.beginPreSpawnRun({
      taskId: 'T-2',
      assignmentId: leased.assignment.assignment_id,
      fencingToken: leased.fencingToken,
      stdoutLogPath: 'out.log',
      stderrLogPath: 'err.log',
      bootId: 'boot-1',
      nowUtc: '2027-01-02T10:00:06Z',
    });
    assert.equal(ledger.getTask('T-2').lifecycle_state, 'RUNNING');

    const leaseB = ledger.acquireCoordinatorLease({
      principalId: 'coord-b',
      bootId: 'boot-2',
      pid: 202,
      forceTakeover: true,
      nowUtc: '2027-01-02T10:00:10Z',
    });
    assert.equal(Number(leaseB.lease_epoch), 2);

    assert.throws(
      () => ledger.completeRun({
        runId: started.run.run_id,
        fencingToken: leased.fencingToken,
        eventId: 'evt-stale-complete-1',
        outcome: 'SUCCEEDED',
        headSha: 'a'.repeat(40),
        nowUtc: '2027-01-02T10:00:11Z',
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_STALE_LEASE_EPOCH' && err.statusCode === 409,
    );
    assert.equal(ledger.getTask('T-2').lifecycle_state, 'RUNNING');
    assert.equal(ledger.getRun(started.run.run_id).state, 'STARTING');
  } finally {
    ledger.close();
  }
});

test('T-623 O-2: ApiGateway awaits async onAttempt so rejections are caught instead of crashing', async () => {
  const gw = new ApiGateway();
  let calls = 0;
  const res = await gw.executeWithFallback({
    runId: 'run-t623-onattempt',
    chain: [
      { providerId: 'p1', invoke: async () => ({ ok: true, from: 'p1' }) },
      { providerId: 'p2', invoke: async () => ({ ok: true, from: 'p2' }) },
    ],
    onAttempt: async (_target, idx) => {
      calls += 1;
      if (idx === 0) throw new Error('telemetry hook failed');
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.usedTarget, 'p2');
  assert.equal(calls, 2);

  await assert.rejects(
    () => gw.executeWithFallback({
      runId: 'run-t623-onattempt-all-fail',
      chain: [{ providerId: 'p1', invoke: async () => ({ ok: true }) }],
      onAttempt: async () => { throw new Error('always fails'); },
    }),
    (err) => err instanceof ArbiterError && err.code === 'ERR_ALL_FALLBACKS_FAILED',
  );
});

test('T-623 O-3: McpHub with allowInsecureHttp still rejects non-http/https schemes', async () => {
  const hub = new McpHub({ allowInsecureHttp: true });
  const tool = { name: 'echo', description: 'Echo tool', inputSchema: { type: 'object' } };
  hub.pinTool('srv-local', tool);

  for (const endpointUrl of ['file:///etc/passwd', 'data:application/json,{}', 'ftp://example.com/mcp']) {
    await assert.rejects(
      () => hub.callTool({ serverId: 'srv-local', endpointUrl, tool, args: {} }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_MCP_INSECURE_ENDPOINT' && err.statusCode === 403,
    );
  }
});
