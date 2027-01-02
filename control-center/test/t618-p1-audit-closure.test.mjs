import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openExecutionIntentStore } from '../src/core/execution-intent-store.mjs';
import { estimatePreRunCostAndQuota } from '../src/core/finops-governance.mjs';
import { collectXiaomiMimoTelemetry } from '../src/core/telemetry-collector.mjs';
import { discoverGrokBotCatalog } from '../src/core/adapters/cli-providers.mjs';
import { createControlCenterMcpServer } from '../src/server/mcp-server.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { buildFleetAnalytics, createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(CC_ROOT, '..');
const CONTRACTS_DIR = path.join(REPO_ROOT, 'contracts');

const { validatePostTask } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'validate-post-task.mjs')).href
);
const { ArbiterLedger } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'orchestrator', 'src', 'ledger', 'state-machine.mjs')).href
);

function createAjv() {
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);
  return ajv;
}

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function computeChain(lines) {
  let prev = 'GENESIS';
  for (const line of lines) prev = sha256Hex(`${prev}\n${line}`);
  return prev;
}

test('T-618 IMP-0344: validatePostTask matches AJV Draft 2020-12 on clean and nested invalid cases', () => {
  const ajv = createAjv();
  const schema = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'post-task.v1.schema.json'), 'utf8'));
  const ajvValidate = ajv.compile(schema);

  const valid = {
    schema_id: 'post-task.v1',
    task_id: 'T-618',
    worker_agent: 'gemini-helium-high',
    status: 'done',
    changed_files: ['scripts/validate-post-task.mjs'],
    direct_kb_writes: false,
    checks_run: [{ command: 'node scripts/validate-post-task.mjs --self-test', exit_code: 0 }],
    lessons_proposed: [{ trigger: 'missing nested check', guard: 'use validateSchemaLite', repro_cmd: 'node --test' }],
    summary: 'Closed nested schema gap.',
  };
  assert.equal(ajvValidate(valid), true);
  assert.equal(validatePostTask(valid).ok, true);

  const invalidCases = [
    ['worker_agent > 64', (o) => { o.worker_agent = 'a'.repeat(65); }],
    ['changed_files non-string item', (o) => { o.changed_files = [42]; }],
    ['changed_files empty item', (o) => { o.changed_files = ['']; }],
    ['checks_run non-object item', (o) => { o.checks_run = ['npm test']; }],
    ['checks_run exit_code > 255', (o) => { o.checks_run[0].exit_code = 256; }],
    ['checks_run exit_code float', (o) => { o.checks_run[0].exit_code = 0.5; }],
    ['checks_run unknown key', (o) => { o.checks_run[0].extra = true; }],
    ['lessons_proposed missing guard', (o) => { o.lessons_proposed = [{ trigger: 'abc' }]; }],
    ['lessons_proposed unknown key', (o) => { o.lessons_proposed[0].extra = 'nope'; }],
    ['lessons_proposed bad repro_cmd', (o) => { o.lessons_proposed[0].repro_cmd = 123; }],
    ['summary non-string', (o) => { o.summary = { text: 'bad' }; }],
    ['summary > 2000', (o) => { o.summary = 's'.repeat(2001); }],
  ];
  for (const [label, mutate] of invalidCases) {
    const sample = structuredClone(valid);
    mutate(sample);
    assert.equal(ajvValidate(sample), false, `AJV should reject ${label}`);
    assert.equal(validatePostTask(sample).ok, false, `validatePostTask should reject ${label}`);
  }
  const canonBypass = validatePostTask({ ...valid, changed_files: ['knowledge/./records/foo.md'] });
  assert.equal(canonBypass.ok, false);
  assert.ok(canonBypass.errors.some((e) => e.startsWith('CANON_WRITE_ATTEMPT')));
});

test('T-618 IMP-0345: ArbiterLedger completeRun().orchResult and recordReview().orchReview pass AJV', (t) => {
  const dir = makeTempDir(t, 'df-t618-orch-');
  const ajv = createAjv();
  const validateResult = ajv.compile(JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'orch.result.v1.schema.json'), 'utf8')));
  const validateReview = ajv.compile(JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'orch.review.v1.schema.json'), 'utf8')));

  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
  ledger.acquireCoordinatorLease({ principalId: 'lead:test', pid: process.pid, bootId: 'boot-618' });
  ledger.createWave({ waveId: 'W-618', projectId: 'V2', repoRoot: dir });
  ledger.enqueueTask({
    taskId: 'T-618',
    projectId: 'V2',
    waveId: 'W-618',
    title: 'Orch Contract Parity',
    tier: 'C2',
    specEpoch: 'spec-618',
    baseSha: '1111111111111111111111111111111111111111',
    writeSet: ['orchestrator/src/ledger/state-machine-lifecycle.mjs'],
  });
  const lease = ledger.leaseTask({ taskId: 'T-618', providerId: 'claude', modelId: 'opus', channel: 'CLI' });
  const run = ledger.beginPreSpawnRun({
    runId: 'run-618-1',
    taskId: 'T-618',
    assignmentId: lease.assignment.assignment_id,
    fencingToken: lease.fencingToken,
    stdoutLogPath: path.join(dir, 'out.log'),
    stderrLogPath: path.join(dir, 'err.log'),
    bootId: 'boot-618',
  });
  const headSha = '2222222222222222222222222222222222222222';
  const done = ledger.completeRun({
    runId: run.run.run_id,
    fencingToken: lease.fencingToken,
    eventId: 'evt-618-done',
    outcome: 'SUCCEEDED',
    headSha,
    resultPayload: { diffDigest: '3333333333333333333333333333333333333333', artifacts: [{ id: 'a1', path: 'out.log', digest: '4444444444444444444444444444444444444444' }] },
  });
  assert.equal(validateResult(done.orchResult), true, JSON.stringify(validateResult.errors));
  assert.equal(done.orchResult.schema_id, 'orch.result.v1');
  assert.equal(done.orchResult.outcome, 'RESULT_REPORTED');
  assert.equal(done.orchResult.trust, 'DATA');

  ledger.transitionTask({ taskId: 'T-618', toState: 'IN_REVIEW', eventId: 'evt-618-in-review' });
  const rev = ledger.recordReview({
    reviewId: 'rev-618-1',
    taskId: 'T-618',
    assignmentId: lease.assignment.assignment_id,
    reviewerProviderId: 'codex',
    reviewerModelId: 'gpt-6.3-astra',
    reviewerVendorFamily: 'openai',
    authorVendorFamily: 'anthropic',
    independenceScore: 0.96,
    headSha,
    diffDigest: '3333333333333333333333333333333333333333',
    specSha256: '5555555555555555555555555555555555555555555555555555555555555555',
    policySha256: '6666666666666666666666666666666666666666666666666666666666666666',
    verdict: 'APPROVE',
    findings: [{ requirement_id: 'IMP-0345', severity: 'minor', file: 'a.mjs', line: 10, evidence: 'clean' }],
    eventId: 'evt-618-rev',
  });
  assert.equal(validateReview(rev.orchReview), true, JSON.stringify(validateReview.errors));
  assert.equal(rev.orchReview.schema_id, 'orch.review.v1');
  assert.equal(rev.orchReview.self_review, false);
  assert.equal(rev.orchReview.findings.length, 1);

  const replay = ledger.recordReview({
    reviewId: 'rev-618-1',
    taskId: 'T-618',
    assignmentId: lease.assignment.assignment_id,
    reviewerProviderId: 'codex',
    reviewerModelId: 'gpt-6.3-astra',
    reviewerVendorFamily: 'openai',
    authorVendorFamily: 'anthropic',
    independenceScore: 0.96,
    headSha,
    diffDigest: '3333333333333333333333333333333333333333',
    specSha256: '5555555555555555555555555555555555555555555555555555555555555555',
    policySha256: '6666666666666666666666666666666666666666666666666666666666666666',
    verdict: 'APPROVE',
    eventId: 'evt-618-rev',
  });
  assert.equal(validateReview(replay.orchReview), true, JSON.stringify(validateReview.errors));
  } finally {
    ledger.close();
  }
});

test('T-618 IMP-0346: status NOT_FETCHED wording, MiMo SQLite JSON1 projection & Grok models_cache semver', async (t) => {
  // 1. Honest Open PRs status when fetchState === 'NOT_FETCHED'
  const mockCtx = {
    roots: { dataDir: CC_ROOT, pluginRoot: CC_ROOT, v2Root: REPO_ROOT },
    sessionToken: 'tok-618',
    stats: { toolCalls: 0 },
    registry: {
      listTools: () => [],
      hasTool: () => false,
      getDashboardSnapshot: async (_ctx, opts) => ({
        generatedAtUtc: new Date().toISOString(),
        modules: [],
        alerts: [],
        summaries: {
          'mission-control': { queuePaused: false, activeJobs: [], agents: {} },
          'queue-workbenches': { tickets: [], collisions: [] },
          'usage-economics': { totals: { today: { totalTokens: 0 }, week: { totalTokens: 0 }, month: { totalTokens: 0 } } },
          'pr-release-gate': {
            fetchState: opts?.skipExternalPrFetch ? 'NOT_FETCHED' : 'FETCHED',
            totalOpen: opts?.skipExternalPrFetch ? 0 : 2,
            totalReady: opts?.skipExternalPrFetch ? 0 : 1,
          },
        },
      }),
    },
  };
  const mcpServer = createControlCenterMcpServer(mockCtx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: 't618-probe', version: '1.0.0' });
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
  });
  const stLocal = await client.callTool({ name: 'get_control_center_status', arguments: {} });
  assert.match(stLocal.content[0].text, /Open PRs: not fetched \(includeExternalPrs=false\)/);
  const stExt = await client.callTool({ name: 'get_control_center_status', arguments: { includeExternalPrs: true } });
  assert.match(stExt.content[0].text, /Open PRs: 2 \(ready: 1\)/);

  // 2. Xiaomi MiMo SQLite JSON1 projection filters user/malformed rows accurately
  const mimoDir = makeTempDir(t, 'df-t618-mimo-');
  const dbPath = path.join(mimoDir, 'mimocode.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE message (session_id TEXT, time_created INTEGER, data TEXT);');
  const ins = db.prepare('INSERT INTO message (session_id, time_created, data) VALUES (?, ?, ?)');
  ins.run('s1', 1000, 'not-valid-json{');
  ins.run('s1', 1001, JSON.stringify({ role: 'user', text: 'x'.repeat(5000) }));
  ins.run('s1', 1002, JSON.stringify({
    role: 'assistant',
    providerID: 'xiaomi',
    modelID: 'mimo-v2.6-flash',
    time: { created: 1002, completed: 2000 },
    tokens: { input: 100, cache: { read: 40, write: 10 }, output: 25, reasoning: 5, total: 180 },
    cost: 0.002,
  }));
  ins.run('s1', 1003, JSON.stringify({
    role: 'assistant',
    providerID: 'other-provider',
    modelID: 'ignored',
    tokens: { input: 999, output: 999, total: 1998 },
  }));
  db.close();
  const mimoSnap = await collectXiaomiMimoTelemetry({ mimocodeDataDir: mimoDir, nowMs: 5000, todayStartMs: 0 });
  assert.equal(mimoSnap.source, 'mimocode_sqlite');
  assert.equal(mimoSnap.records.length, 1);
  assert.equal(mimoSnap.records[0].usage.inputTokens, 150);
  assert.equal(mimoSnap.records[0].usage.cachedInputTokens, 40);
  assert.equal(mimoSnap.records[0].usage.outputTokens, 25);
  assert.equal(mimoSnap.records[0].usage.totalTokens, 180);

  // 3. Grok discovery reads models_cache.json semver cleanly without spawning
  const grokHome = makeTempDir(t, 'df-t618-grok-');
  fs.writeFileSync(path.join(grokHome, 'models_cache.json'), JSON.stringify({ grok_version: '2.4.1', models: {} }), 'utf8');
  const grokRes = await discoverGrokBotCatalog({ id: 'grok-bot' }, { grokHomeOverride: grokHome });
  assert.equal(grokRes.grokMeta.cliSemver, '2.4.1');
});

test('T-618 IMP-0349: ExecutionIntent concurrent bootstrap, dual-rename crash recovery & tamper rejection', (t) => {
  const dir = makeTempDir(t, 'df-t618-intent-');
  const dbPath = path.join(dir, 'intents.sqlite');
  const logPath = path.join(dir, 'evidence.jsonl');
  const manPath = path.join(dir, 'evidence.manifest.json');
  const store = openExecutionIntentStore({ dbPath, evidenceLogPath: logPath, manifestPath: manPath });
  let s2 = null;
  try {

  const insertRow = (key, ts) => {
    const payload = { ordinal: key === 'k1' ? 1 : 2, idempotencyKey: key, taskId: 'T-618', sessionName: 's1', requestDigest: 'a'.repeat(64), state: 'admitted', reasonCode: 'ADMITTED', atUtc: ts };
    const pJson = JSON.stringify(payload);
    store.db.prepare('INSERT INTO execution_evidence_entries (idempotency_key, event_type, payload_json, entry_sha256, created_at_utc) VALUES (?, ?, ?, ?, ?)')
      .run(key, 'ADMITTED', pJson, sha256Hex(pJson), ts);
    return JSON.stringify({ ...payload, entrySha256: sha256Hex(pJson) });
  };

  // 1. Concurrent initial bootstrap (>1 DB rows, no prior files) succeeds
  const line1 = insertRow('k1', '2027-01-01T10:00:00Z');
  const line2 = insertRow('k2', '2027-01-01T10:01:00Z');
  const bootMan = store.syncEvidenceLogFromDb();
  assert.equal(bootMan.lineCount, 2);
  assert.equal(store.verifyEvidenceLogIntegrity().ok, true);

  // 2. Post-publish deletion of log+manifest MUST still fail closed
  fs.unlinkSync(logPath);
  fs.unlinkSync(manPath);
  assert.throws(() => store.syncEvidenceLogFromDb(), (e) => e?.code === 'EVIDENCE_LOG_MISSING_FOR_DB_ROWS');

  // 3. Initial crash window (log exists without manifest, published=0, publishing>0) recovers cleanly
  const dir2 = makeTempDir(t, 'df-t618-intent2-');
  s2 = openExecutionIntentStore({
    dbPath: path.join(dir2, 'intents.sqlite'),
    evidenceLogPath: path.join(dir2, 'evidence.jsonl'),
    manifestPath: path.join(dir2, 'evidence.manifest.json'),
  });
  const r2p1 = { ordinal: 1, idempotencyKey: 'a1', taskId: 'T-618', sessionName: 's1', requestDigest: 'b'.repeat(64), state: 'admitted', reasonCode: 'ADMITTED', atUtc: '2027-01-01T10:00:00Z' };
  const r2j1 = JSON.stringify(r2p1);
  const r2l1 = JSON.stringify({ ...r2p1, entrySha256: sha256Hex(r2j1) });
  s2.db.prepare('INSERT INTO execution_evidence_entries (idempotency_key, event_type, payload_json, entry_sha256, created_at_utc) VALUES (?, ?, ?, ?, ?)')
    .run('a1', 'ADMITTED', r2j1, sha256Hex(r2j1), r2p1.atUtc);
  s2.db.prepare('UPDATE execution_evidence_meta SET published_ordinal = 0, publishing_ordinal = 1 WHERE id = 1').run();
  fs.writeFileSync(path.join(dir2, 'evidence.jsonl'), `${r2l1}\n`, 'utf8');
  const recInit = s2.syncEvidenceLogFromDb();
  assert.equal(recInit.lineCount, 1);

  // 4. Incremental crash window (log has 2 lines, manifest still at 1, publishing=2 > published=1) recovers cleanly
  const r2p2 = { ordinal: 2, idempotencyKey: 'a2', taskId: 'T-618', sessionName: 's1', requestDigest: 'c'.repeat(64), state: 'admitted', reasonCode: 'ADMITTED', atUtc: '2027-01-01T10:01:00Z' };
  const r2j2 = JSON.stringify(r2p2);
  const r2l2 = JSON.stringify({ ...r2p2, entrySha256: sha256Hex(r2j2) });
  s2.db.prepare('INSERT INTO execution_evidence_entries (idempotency_key, event_type, payload_json, entry_sha256, created_at_utc) VALUES (?, ?, ?, ?, ?)')
    .run('a2', 'ADMITTED', r2j2, sha256Hex(r2j2), r2p2.atUtc);
  s2.db.prepare('UPDATE execution_evidence_meta SET published_ordinal = 1, publishing_ordinal = 2 WHERE id = 1').run();
  fs.writeFileSync(path.join(dir2, 'evidence.jsonl'), `${r2l1}\n${r2l2}\n`, 'utf8');
  const recInc = s2.syncEvidenceLogFromDb();
  assert.equal(recInc.lineCount, 2);
  assert.equal(recInc.headSha256, computeChain([r2l1, r2l2]));

  // 5. Post-publish tamper of manifest without publishing_ordinal > published_ordinal fails closed
  fs.writeFileSync(path.join(dir2, 'evidence.manifest.json'), JSON.stringify({ schemaVersion: 1, lineCount: 1, byteLength: Buffer.byteLength(`${r2l1}\n`), headSha256: computeChain([r2l1]) }), 'utf8');
  assert.throws(() => s2.syncEvidenceLogFromDb(), (e) => e?.code === 'EVIDENCE_LOG_HASH_MISMATCH');

  // 6. Real line mismatch still fails closed
  fs.writeFileSync(path.join(dir2, 'evidence.jsonl'), `${r2l1}\n{"evil":true}\n`, 'utf8');
  assert.throws(() => s2.syncEvidenceLogFromDb(), (e) => e?.code === 'EVIDENCE_DB_ENTRY_MISMATCH');

  // 7. Evidence rollback (< published_ordinal) with matching manifest MUST fail closed
  s2.db.prepare('UPDATE execution_evidence_meta SET published_ordinal = 2, publishing_ordinal = 2 WHERE id = 1').run();
  fs.writeFileSync(path.join(dir2, 'evidence.jsonl'), `${r2l1}\n`, 'utf8');
  fs.writeFileSync(path.join(dir2, 'evidence.manifest.json'), JSON.stringify({ schemaVersion: 1, lineCount: 1, byteLength: Buffer.byteLength(`${r2l1}\n`), headSha256: computeChain([r2l1]) }), 'utf8');
  assert.throws(() => s2.syncEvidenceLogFromDb(), (e) => e?.code === 'EVIDENCE_LOG_LENGTH_MISMATCH');
  assert.equal(JSON.parse(line1).ordinal, 1);
  assert.equal(JSON.parse(line2).ordinal, 2);
  assert.equal(computeChain([line1, line2]), bootMan.headSha256);
  } finally {
    if (s2) s2.close();
    store.close();
  }
});

test('T-618 IMP-0351: unpriced model fails closed, estimator refreshes spend, fleet analytics avoids double-counting & mixed scopes', async () => {
  // 1. Unpriced model under configured budget limit fails closed
  const unpriced = estimatePreRunCostAndQuota({
    providerId: 'unknown-vendor',
    modelId: 'mystery-model',
    estimatedInputTokens: 10000,
    estimatedOutputTokens: 5000,
    pricingCatalog: { rates: {} },
    budgetLimitUsd: 10,
    spentUsd: 1,
  });
  assert.equal(unpriced.unpriced, true);
  assert.equal(unpriced.budgetGate.allowed, false);
  assert.equal(unpriced.budgetGate.tier, 'UNPRICED_MODEL');

  // 2. Estimator refreshes stale/missing snapshot via registry.invokeTool (IMM-08) and fails closed on telemetry failure
  let catalogReads = 0;
  const registry = createModuleRegistry([createUsageEconomicsModule()]);
  const res = await registry.invokeTool('app_estimate_project_effort', {
    projectClass: 'C2',
    interfaceType: 'web',
    mandatoryRequirements: 10,
    providerId: 'codex',
    modelId: 'gpt-6.3-astra',
    estimatedInputTokens: 10000,
    estimatedOutputTokens: 2000,
  }, {
    roots: { v2Root: '' },
    store: {
      readPricingCatalog: async () => { catalogReads += 1; return { rates: { 'codex:gpt-6.3-astra': { inputPer1M: 1, cachedInputPer1M: 0.1, outputPer1M: 4 } } }; },
      readControlConfig: async () => ({ finopsBudget: { monthlyLimitUsd: 25 }, agents: {} }),
      readScoreboard: async () => ({ agents: [] }),
    },
  });
  assert.equal(res.ok, true);
  assert.ok(catalogReads >= 1);
  assert.equal(res.preRunCostEstimate.spentSource, 'missing_live_spend');
  assert.equal(res.preRunCostEstimate.budgetGate.allowed, false);

  // 3. No double-count between session logs & ARBITER, and scope-consistent costPerFirstPassSuccessUsd
  const analytics = buildFleetAnalytics({
    adapters: { all: { codex: { displayName: 'Codex', defaultChannel: 'CLI', models: [{ id: 'gpt-6.3-astra' }] } } },
    controlConfig: { agents: { codex: { enabled: true, channel: 'CLI', model: 'gpt-6.3-astra' } } },
    scoreboard: { agents: [] },
    snap: {
      byProvider: { codex: { windows: { allTime: { totalTokens: 50000, estimatedApiCostUsd: 10.0, cacheSavingsUsd: 2.0 } } } },
      modelsBreakdown: [
        { providerId: 'codex', modelId: 'gpt-6.3-astra', windows: { allTime: { totalTokens: 10000, estimatedApiCostUsd: 2.0, cacheSavingsUsd: 0.5 } } },
      ],
    },
    arbiterLedger: {
      telemetryRows: [
        { providerId: 'codex', modelId: 'gpt-6.3-astra', channel: 'CLI', totalTokens: 12000, runsTotal: 4, firstPassCount: 2, costUsdTotal: 1.5, cacheSavingsTotal: 0.25, compositeScore: 90 },
        { providerId: 'codex', modelId: 'other-model', channel: 'CLI', totalTokens: 8000, runsTotal: 6, firstPassCount: 6, costUsdTotal: 6.0, compositeScore: 80 },
      ],
    },
    cachedFreshness: {},
  });
  const row = analytics.leaderboard.find((r) => r.providerId === 'codex' && r.modelId === 'gpt-6.3-astra');
  assert.ok(row);
  assert.equal(row.totalTokens, 12000); // max(10000, 12000), not 22000 or 62000
  assert.equal(row.costUsd, 2.0); // max(2.0, 1.5), not 3.5 or 11.5
  assert.equal(row.runsTotal, 4); // exact model scope, not 10
  assert.equal(row.firstPassRate, 50); // 2/4, not 8/10
  assert.equal(row.costPerFirstPassSuccessUsd, 0.75); // 1.5 / 2 in same arbExact scope
});

test('T-618 L1: improvement-journal-cli record-fix-outcome updates item status to fixed', (t) => {
  const dataDir = makeTempDir(t, 'df-t618-ij-');
  const cliPath = path.join(CC_ROOT, 'scripts', 'improvement-journal-cli.mjs');
  const addRaw = execFileSync(process.execPath, [
    cliPath, 'record-gate-failure',
    '--data-dir', dataDir,
    '--gate', 't618-test',
    '--message', 'synthetic failure for record-fix-outcome roundtrip',
  ], { encoding: 'utf8' });
  const addRes = JSON.parse(addRaw);
  assert.equal(addRes.ok, true);
  const itemId = addRes.item.id;
  assert.equal(addRes.item.status, 'new');

  const fixRaw = execFileSync(process.execPath, [
    cliPath, 'record-fix-outcome',
    '--data-dir', dataDir,
    '--id', itemId,
    '--status', 'fixed',
    '--notes', 'fixed in T-618',
    '--guard-test', 't618-p1-audit-closure.test.mjs',
  ], { encoding: 'utf8' });
  const fixRes = JSON.parse(fixRaw);
  assert.equal(fixRes.ok, true);
  assert.equal(fixRes.item.status, 'fixed');
});
