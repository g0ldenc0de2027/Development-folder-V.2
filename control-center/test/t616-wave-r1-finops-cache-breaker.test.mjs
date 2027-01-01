import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  closeCasDbPool,
  LocalCasCache,
} from '../src/core/cache-engine.mjs';
import {
  resolveFleetBudgetGate,
  runFleetPrompt,
} from '../src/core/fleet-prompt-runner.mjs';
import {
  createPersistentLlmCircuitBreaker,
} from '../src/core/llm-circuit-breaker-store.mjs';
import { createAiDialogModule } from '../src/modules/ai-dialog.mjs';
import { createFleetModelsModule } from '../src/modules/fleet-models.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createSpecStudioModule } from '../src/modules/spec-studio.mjs';
import { createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');

async function withTempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    closeCasDbPool(dir);
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

const SAMPLE_PRICING = {
  rates: {
    'workbuddy:hy4.1-flash': { inputPer1M: 0.5, cachedInputPer1M: 0.05, outputPer1M: 1.5 },
    'codex:gpt-6.3-astra': { inputPer1M: 4.0, cachedInputPer1M: 0.4, outputPer1M: 16.0 },
    'kimi:kimi-code/k3.2-flash': { inputPer1M: 0.6, cachedInputPer1M: 0.1, outputPer1M: 2.0 },
    'mimo:xiaomi/mimo-v2.6-flash': { inputPer1M: 0.3, cachedInputPer1M: 0.03, outputPer1M: 1.0 },
  },
};

function makeMockStore(cfg = {}, overrides = {}) {
  return {
    getConfig: () => cfg,
    readControlConfig: async () => cfg,
    readPricingCatalog: async () => SAMPLE_PRICING,
    readScoreboard: async () => ({ agents: [] }),
    readTelemetry: async () => [],
    mutateControlConfig: async (fn) => {
      const next = structuredClone(cfg);
      fn(next);
      return next;
    },
    appendOperatorAudit: async () => {},
    ...overrides,
  };
}

test('T-616 DEBT-024 (IMP-0341/0376/0377): runFleetPrompt fails closed on null/malformed/spoofed gates, missing live spend, and coercible inputs', async () => {
  let calls = 0;
  const execSpy = async () => {
    calls += 1;
    return { ok: true, stdout: JSON.stringify({ result: 'OK' }) };
  };

  // Explicit null must fail closed (never treated as bypass)
  const nullBlocked = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'test null gate',
    budgetGate: null,
    bypassCircuitBreaker: true,
    cliExecutor: execSpy,
  });
  assert.equal(nullBlocked.ok, false);
  assert.equal(nullBlocked.errorCode, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(calls, 0);

  // Explicit empty/malformed object must fail closed
  const malformedBlocked = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'test malformed gate',
    budgetGate: {},
    bypassCircuitBreaker: true,
    cliExecutor: execSpy,
  });
  assert.equal(malformedBlocked.ok, false);
  assert.equal(malformedBlocked.errorCode, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(calls, 0);

  // Explicit { allowed: true } CANNOT bypass configured monthly budget policy (tighten-only!)
  const spoofBlocked = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'test spoof allowed',
    budgetGate: { allowed: true, tier: 'OK' },
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 5 } }),
    ctx: { budgetSpentUsd: 6 },
    bypassCircuitBreaker: true,
    cliExecutor: execSpy,
  });
  assert.equal(spoofBlocked.ok, false);
  assert.equal(spoofBlocked.errorCode, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(spoofBlocked.budgetGate.tier, 'BLOCK_100');
  assert.equal(calls, 0);

  // Unbounded store allows execution and attaches budgetGate
  const okRun = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'test unbounded',
    store: makeMockStore({}),
    bypassCircuitBreaker: true,
    cliExecutor: execSpy,
  });
  assert.equal(okRun.ok, true);
  assert.equal(okRun.budgetGate.tier, 'UNBOUNDED');
  assert.equal(okRun.budgetGate.allowed, true);
  assert.equal(calls, 1);

  // Missing live spend MUST ignore caller-provided spentUsd: 0 and fail closed
  const gateMissingSpend = await resolveFleetBudgetGate({
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 10 } }),
    spentUsd: 0,
  });
  assert.equal(gateMissingSpend.allowed, false);
  assert.equal(gateMissingSpend.tier, 'INVALID_LIMIT');
  assert.equal(gateMissingSpend.source, 'missing_live_spend');

  // Coercible non-numeric values (whitespace string, array) must fail closed
  const wsGate = await resolveFleetBudgetGate({
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 10 } }),
    ctx: { budgetSpentUsd: '   ' },
  });
  assert.equal(wsGate.allowed, false);
  assert.equal(wsGate.source, 'missing_live_spend');

  const arrGate = await resolveFleetBudgetGate({
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 10 } }),
    ctx: { budgetSpentUsd: [0] },
  });
  assert.equal(arrGate.allowed, false);
  assert.equal(arrGate.source, 'missing_live_spend');

  // Coercible invalid override limit [100] must NOT override a $5 configured limit
  const arrLimitGate = await resolveFleetBudgetGate({
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 5 } }),
    ctx: { budgetSpentUsd: 6 },
    budgetLimitUsd: [100],
  });
  assert.equal(arrLimitGate.allowed, false);
  assert.equal(arrLimitGate.source, 'invalid_limit');
});

test('T-616 DEBT-024 (IMP-0341/0378): full registry with empty telemetry fails closed; parallel runs reserve budget atomically', async (t) => {
  const tmpDir = await withTempDir(t, 'df-t616-dlg-');
  const registry = createModuleRegistry([createAiDialogModule(), createUsageEconomicsModule()]);
  let cliCalls = 0;
  const baseCtx = {
    roots: { dataDir: tmpDir, pluginRoot: tmpDir, v2Root: tmpDir, kbRoot: '', kbVaultStatus: 'disconnected' },
    sessionToken: 'tok-t616-dlg',
    registry,
    cliExecutor: async () => {
      cliCalls += 1;
      return { ok: true, stdout: JSON.stringify({ result: 'LIVE_REPLY', usage: { total_tokens: 50 }, total_cost_usd: 0.01 }), exitCode: 0 };
    },
  };

  // Empty zero-initialized telemetry inside usage-economics fallback must fail closed under configured limit
  const emptyTelGate = await resolveFleetBudgetGate({
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 5 } }),
    ctx: {
      finopsSummary: {
        totals: { month: { estimatedApiCostUsd: 0, sessions: 0, totalTokens: 0 }, allTime: { sessions: 0 } },
        byProvider: { codex: { telemetryAvailable: false } },
      },
    },
  });
  assert.equal(emptyTelGate.allowed, false);
  assert.equal(emptyTelGate.source, 'missing_live_spend');

  // 1. Over budget -> FINOPS_BUDGET_BLOCKED, 0 CLI calls
  const blocked = await registry.invokeTool('app_ai_dialog_action', {
    action: 'send_message',
    providerId: 'workbuddy-ai',
    text: 'Check budget block',
    _appToken: baseCtx.sessionToken,
  }, {
    ...baseCtx,
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 5 } }),
    budgetSpentUsd: 6,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.recoverable, true);
  assert.equal(blocked.code, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(blocked.budgetGate.tier, 'BLOCK_100');
  assert.equal(blocked.budgetGate.allowed, false);
  assert.equal(cliCalls, 0);

  // 2. Missing live spend with configured budget -> fails closed
  const missingSpend = await registry.invokeTool('app_ai_dialog_action', {
    action: 'send_message',
    providerId: 'workbuddy-ai',
    text: 'Check missing spend',
    _appToken: baseCtx.sessionToken,
  }, {
    ...baseCtx,
    registry: createModuleRegistry([createAiDialogModule()]),
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 5 } }),
  });
  assert.equal(missingSpend.ok, false);
  assert.equal(missingSpend.code, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(missingSpend.budgetGate.tier, 'INVALID_LIMIT');
  assert.equal(cliCalls, 0);

  // 3. Under budget -> dispatches normally and exposes budgetGate
  const allowed = await registry.invokeTool('app_ai_dialog_action', {
    action: 'send_message',
    providerId: 'workbuddy-ai',
    text: 'Check allowed spend',
    _appToken: baseCtx.sessionToken,
  }, {
    ...baseCtx,
    store: makeMockStore({ finopsBudget: { monthlyLimitUsd: 20 } }),
    budgetSpentUsd: 2,
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.budgetGate.allowed, true);
  assert.equal(allowed.budgetGate.tier, 'OK');
  assert.equal(cliCalls, 1);

  // 4. Parallel runFleetPrompt dispatches reserve projected USD atomically so only one can spend remaining $4
  let parallelCalls = 0;
  const storeParallel = makeMockStore({ finopsBudget: { monthlyLimitUsd: 10 } });
  Object.assign(storeParallel, { roots: { dataDir: path.join(tmpDir, 'parallel-scope') } });
  const slowExec = async () => {
    parallelCalls += 1;
    await new Promise((r) => setTimeout(r, 40));
    return { ok: true, stdout: JSON.stringify({ result: 'PAR_OK' }) };
  };
  const [r1, r2] = await Promise.all([
    runFleetPrompt({
      providerId: 'codex',
      prompt: 'p1',
      store: storeParallel,
      ctx: { budgetSpentUsd: 6 },
      projectedAddUsd: 3,
      bypassCircuitBreaker: true,
      cliExecutor: slowExec,
    }),
    runFleetPrompt({
      providerId: 'codex',
      prompt: 'p2',
      store: storeParallel,
      ctx: { budgetSpentUsd: 6 },
      projectedAddUsd: 3,
      bypassCircuitBreaker: true,
      cliExecutor: slowExec,
    }),
  ]);
  const oks = [r1, r2].filter((r) => r.ok);
  const blocks = [r1, r2].filter((r) => r.errorCode === 'FINOPS_BUDGET_BLOCKED');
  assert.equal(oks.length, 1);
  assert.equal(blocks.length, 1);
  assert.equal(parallelCalls, 1);
});

test('T-616 DEBT-024 (IMP-0341/0379): app_spec_studio_action run_boosters blocks projected overruns and unconfigured pricing', async (t) => {
  const tmpDir = await withTempDir(t, 'df-t616-ss-');
  const registry = createModuleRegistry([createSpecStudioModule()]);
  let cliCalls = 0;
  let httpCalls = 0;
  const baseCtx = {
    roots: { v2Root: tmpDir, devFolderRoot: tmpDir, pluginRoot: tmpDir, dataDir: tmpDir },
    sessionToken: 'tok-t616-ss',
    httpFetch: async () => {
      httpCalls += 1;
      return { ok: true, json: async () => ({ ok: true, cards: [] }) };
    },
    cliExecutor: async () => {
      cliCalls += 1;
      return { ok: true, stdout: JSON.stringify([{ title: 'T', quote: 'Q', source: 'cli', confidence: 'high' }]), exitCode: 0 };
    },
  };

  const storeOver = makeMockStore({ activeWorkspacePath: tmpDir, finopsBudget: { monthlyLimitUsd: 5 } });
  await registry.invokeTool('app_spec_studio_action', {
    action: 'save_brief_intake',
    briefText: 'Budgeted B2B webhook service.',
    _appToken: baseCtx.sessionToken,
  }, { ...baseCtx, store: storeOver });
  await registry.invokeTool('app_spec_studio_action', {
    action: 'save_config',
    preset: 'max',
    _appToken: baseCtx.sessionToken,
  }, { ...baseCtx, store: storeOver });

  // Projected overrun: spentUsd=4.9, limit=5.0, max boosters projected USD pushes past $5.0!
  const projBlocked = await registry.invokeTool('app_spec_studio_action', {
    action: 'run_boosters',
    live: true,
    _appToken: baseCtx.sessionToken,
  }, { ...baseCtx, store: storeOver, budgetSpentUsd: 4.9 });
  assert.equal(projBlocked.ok, false);
  assert.equal(projBlocked.recoverable, true);
  assert.equal(projBlocked.code, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(projBlocked.budgetGate.tier, 'BLOCK_100');
  assert.equal(cliCalls, 0);
  assert.equal(httpCalls, 0);

  // Unconfigured pricing under a configured limit must fail closed
  const storeNoPricing = makeMockStore(
    { activeWorkspacePath: tmpDir, finopsBudget: { monthlyLimitUsd: 50 } },
    { readPricingCatalog: async () => ({ rates: {} }) },
  );
  const noPriceBlocked = await registry.invokeTool('app_spec_studio_action', {
    action: 'run_boosters',
    live: true,
    _appToken: baseCtx.sessionToken,
  }, { ...baseCtx, store: storeNoPricing, budgetSpentUsd: 1 });
  assert.equal(noPriceBlocked.ok, false);
  assert.equal(noPriceBlocked.code, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(cliCalls, 0);
  assert.equal(httpCalls, 0);

  // Rejected readPricingCatalog under configured limit must still fail closed (never drop hasBudgetLimit)
  const storePricingReject = makeMockStore(
    { activeWorkspacePath: tmpDir, finopsBudget: { monthlyLimitUsd: 50 } },
    { readPricingCatalog: async () => { throw new Error('CATALOG_IO_FAIL'); } },
  );
  const priceRejectRes = await registry.invokeTool('app_spec_studio_action', {
    action: 'run_boosters',
    live: true,
    _appToken: baseCtx.sessionToken,
  }, { ...baseCtx, store: storePricingReject, budgetSpentUsd: 1 });
  assert.equal(priceRejectRes.ok, false);
  assert.equal(priceRejectRes.code, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(cliCalls, 0);
  assert.equal(httpCalls, 0);

  // Under budget with valid pricing (covering all dispatched boosters) executes boosters normally
  const storeOk = makeMockStore({ activeWorkspacePath: tmpDir, finopsBudget: { monthlyLimitUsd: 50 } });
  const okRes = await registry.invokeTool('app_spec_studio_action', {
    action: 'run_boosters',
    live: true,
    _appToken: baseCtx.sessionToken,
  }, { ...baseCtx, store: storeOk, budgetSpentUsd: 1 });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.budgetGate.allowed, true);
  assert.ok(cliCalls > 0);
  assert.ok(httpCalls > 0);
});

test('T-616 DEBT-045 (IMP-0357/0380/0381): LocalCasCache true READ_ONLY, safe pool retire, concurrent init, expires index & zero Atomics.wait', async (t) => {
  const cacheEngineSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'core', 'cache-engine.mjs'), 'utf8');
  const cachePrefixSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'core', 'cache-prefix-tools.mjs'), 'utf8');
  assert.equal(/Atomics\s*\.\s*wait\s*\(/.test(cacheEngineSrc), false);
  assert.equal(/Atomics\s*\.\s*wait\s*\(/.test(cachePrefixSrc), false);
  assert.equal(cacheEngineSrc.split(/\r?\n/).length < 1100, true);

  // Cold READ_ONLY on nonexistent dir MUST NOT create DB file or mutate via prune()/clear()
  const emptyDir = await withTempDir(t, 'df-t616-ro-empty-');
  const coldRo = new LocalCasCache({ store: { roots: { dataDir: emptyDir } }, mode: 'READ_ONLY' });
  const coldMiss = await coldRo.get({ key: 'missing', providerId: 'codex' });
  assert.equal(coldMiss.hit, false);
  assert.equal((await coldRo.prune()).skipped, 'CACHE_MODE_READ_ONLY');
  assert.equal((await coldRo.clear()).skipped, 'CACHE_MODE_READ_ONLY');
  assert.deepEqual(await fs.readdir(emptyDir), []);

  const dir = await withTempDir(t, 'df-t616-cas-');
  const store = { roots: { dataDir: dir } };
  const now = Date.now();

  // Concurrent cold opens on pooled & keepOpen instances must succeed with zero leaked handles
  const casKeep = new LocalCasCache({ store, maxEntries: 10, keepOpen: true });
  await Promise.all([
    casKeep.put({ key: 'ck-1', providerId: 'codex', value: { n: 1 }, tokens: 10, nowMs: now }),
    casKeep.put({ key: 'ck-2', providerId: 'codex', value: { n: 2 }, tokens: 10, nowMs: now + 1 }),
    new LocalCasCache({ store, maxEntries: 10, idleCloseMs: 150 }).put({ key: 'cp-1', providerId: 'codex', value: { n: 3 }, tokens: 10, nowMs: now + 2 }),
  ]);
  casKeep.close();

  const cas = new LocalCasCache({ store, maxEntries: 3, idleCloseMs: 150 });
  await cas.clear();
  for (let i = 0; i < 5; i += 1) {
    const put = await cas.put({ key: `lru-${i}`, providerId: 'codex', value: { i }, tokens: 10, nowMs: now + 10 + i });
    assert.equal(put.ok, true);
    assert.equal(put.entriesCount, Math.min(i + 1, 3));
  }

  // Verify idx_cas_entries_expires is created and used by SQLite query planner
  const eqpDb = new DatabaseSync(cas.cacheFilePath, { readOnly: true });
  try {
    const eqp = eqpDb.prepare('EXPLAIN QUERY PLAN DELETE FROM cas_entries WHERE expires_at_ms <= ?').all(now);
    const planText = eqp.map((r) => r.detail).join(' | ');
    assert.ok(planText.includes('idx_cas_entries_expires'), `Expected idx_cas_entries_expires in ${planText}`);
  } finally {
    eqpDb.close();
  }

  // Verify event loop stays responsive & cold READ_ONLY succeeds under active BEGIN IMMEDIATE writer lock
  closeCasDbPool(dir);
  const locker = new DatabaseSync(cas.cacheFilePath);
  locker.exec('BEGIN IMMEDIATE;');
  let ticks = 0;
  const interval = setInterval(() => { ticks += 1; }, 15);
  const releaseTimer = setTimeout(() => {
    try { locker.exec('ROLLBACK;'); } catch { /* ignore */ }
    try { locker.close(); } catch { /* ignore */ }
  }, 120);
  try {
    const roCas = new LocalCasCache({ store, mode: 'READ_ONLY', idleCloseMs: 150 });
    const roHit = await roCas.get({ key: 'lru-4', providerId: 'codex', nowMs: now + 20 });
    assert.equal(roHit.hit, true);
    assert.deepEqual(roHit.value, { i: 4 });

    // Trigger retirement while contended put() is active — must NOT invalidate the in-flight operation!
    const contendedPromise = cas.put({ key: 'contended-ok', providerId: 'codex', value: { ok: true }, tokens: 5, nowMs: now + 30 });
    closeCasDbPool(dir);
    const contended = await contendedPromise;
    assert.equal(contended.ok, true);
    assert.ok(ticks >= 3, `Expected event loop to keep ticking under SQLite lock, got ticks=${ticks}`);
  } finally {
    clearInterval(interval);
    clearTimeout(releaseTimer);
    try { locker.close(); } catch { /* ignore */ }
  }

  await new Promise((resolve) => setTimeout(resolve, 220));

  // Entry-point check via ModuleRegistry.invokeTool (positive + negative schema guard)
  const reg = createModuleRegistry([createUsageEconomicsModule()]);
  const putViaTool = await reg.invokeTool('app_cache_engine_action', {
    action: 'cas_put',
    key: 'ep-key',
    value: { from: 'registry' },
    providerId: 'codex',
    tokens: 42,
    _appToken: 'tok-t616-cas',
  }, { store: { ...store, ...makeMockStore({}) }, sessionToken: 'tok-t616-cas' });
  assert.equal(putViaTool.ok, true);
  await assert.rejects(
    () => reg.invokeTool('app_cache_engine_action', { action: 'cas_put', __bogusKey: 1, _appToken: 'tok-t616-cas' }, { store, sessionToken: 'tok-t616-cas' }),
    /INVALID_TOOL_ARGS/,
  );
});

test('T-616 DEBT-046 (IMP-0352/0382/0383): SQLite circuit breaker is fail-closed, retains escalation & generation tombstones, prevents double-escalation', async (t) => {
  const storeSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'core', 'llm-circuit-breaker-store.mjs'), 'utf8');
  assert.equal(/Atomics\s*\.\s*wait\s*\(/.test(storeSrc), false);

  // 1. Fail-closed on corrupt/unusable path (directory path instead of file -> SQLite error)
  const badDir = await withTempDir(t, 'df-t616-cb-bad-');
  const blockedDirAsDb = path.join(badDir, 'not-a-file.sqlite');
  await fs.mkdir(blockedDirAsDb, { recursive: true });
  const badBreaker = createPersistentLlmCircuitBreaker({ statePath: path.join(badDir, 'not-a-file.json') });
  const failClosedGate = badBreaker.canExecute('codex');
  assert.equal(failClosedGate.allowed, false);
  assert.equal(failClosedGate.unavailable, true);
  const localTrip = badBreaker.recordFailure('mimo', { httpStatus: 429, stderr: 'rate limit' });
  assert.equal(localTrip.tripped, true);
  assert.equal(localTrip.persisted, false);
  // Stale success cannot clear a fallback trip whose generation exceeded pre-failure gen
  assert.equal(badBreaker.recordSuccess('mimo', 0), false);
  assert.ok(localTrip.generation >= 1);

  const dir = await withTempDir(t, 'df-t616-cb-');
  const statePath = path.join(dir, 'llm-circuit-breaker.json');
  const t0 = Date.now();

  // Seed legacy JSON with one unexpired provider and one expired provider
  await fs.writeFile(statePath, JSON.stringify({
    schemaVersion: 1,
    savedAtMs: t0,
    providers: {
      deepseek: { fails: 1, trips: 1, openUntilMs: t0 + 60_000, generation: 2, lastKind: 'RATE_LIMIT', lastReason: 'HTTP_429_RATE_LIMIT' },
      staleprov: { fails: 1, trips: 1, openUntilMs: t0 - 1_000, generation: 1, lastKind: 'RATE_LIMIT', lastReason: 'HTTP_429_RATE_LIMIT' },
    },
  }), 'utf8');

  const parentBreaker = createPersistentLlmCircuitBreaker({ statePath, nowFn: () => t0 });
  assert.equal(parentBreaker.canExecute('deepseek', t0).allowed, false);
  assert.equal(parentBreaker.getSnapshot(t0).staleprov, undefined);

  // Spawn 2 concurrent OS processes tripping codex and mimo simultaneously
  const modUrl = pathToFileURL(path.join(CC_ROOT, 'src', 'core', 'llm-circuit-breaker-store.mjs')).href;
  const runTripWorker = (providerId, ts) => new Promise((resolve, reject) => {
    const script = `
      import { createPersistentLlmCircuitBreaker } from ${JSON.stringify(modUrl)};
      const b = createPersistentLlmCircuitBreaker({ statePath: ${JSON.stringify(statePath)} });
      const res = b.recordFailure(${JSON.stringify(providerId)}, { httpStatus: 429, stderr: 'rate limit' }, ${ts});
      process.stdout.write(JSON.stringify(res));
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (c) => { out += String(c); });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`worker ${providerId} exit ${code}`))));
  });
  await Promise.all([runTripWorker('codex', t0), runTripWorker('mimo', t0)]);

  // Sibling instance sees ALL three open providers with zero lost updates
  assert.equal(parentBreaker.canExecute('codex', t0 + 1000).allowed, false);
  assert.equal(parentBreaker.canExecute('mimo', t0 + 1000).allowed, false);
  assert.equal(parentBreaker.canExecute('deepseek', t0 + 1000).allowed, false);
  const snap = parentBreaker.getSnapshot(t0 + 1000);
  assert.equal(snap.codex?.open, true);
  assert.equal(snap.mimo?.open, true);
  assert.equal(snap.deepseek?.open, true);

  // Same-provider concurrent trips while open must NOT double-escalate
  const [same1, same2] = await Promise.all([runTripWorker('qoder', t0), runTripWorker('qoder', t0)]);
  assert.equal([same1, same2].filter((r) => r.tripped).length, 1);
  assert.equal(Math.max(same1.trips, same2.trips), 1);

  // Restart after cooldown expiry MUST preserve escalation ladder (60s -> 300s)
  const afterExpiry = t0 + 120_000;
  const restarted = createPersistentLlmCircuitBreaker({ statePath, nowFn: () => afterExpiry });
  assert.equal(restarted.canExecute('qoder', afterExpiry).allowed, true);
  const secondTrip = restarted.recordFailure('qoder', { httpStatus: 429, stderr: 'rate limit' }, afterExpiry);
  assert.equal(secondTrip.tripped, true);
  assert.equal(secondTrip.trips, 2);
  assert.equal(secondTrip.cooldownMs, 300_000);

  // reset() uses generation-incrementing tombstone so stale success cannot clear a subsequent trip
  const genBeforeReset = restarted.getGeneration('codex');
  restarted.reset('codex');
  assert.ok(restarted.getGeneration('codex') > genBeforeReset);
  restarted.recordFailure('codex', { httpStatus: 429, stderr: 'rate limit' }, afterExpiry);
  assert.equal(restarted.recordSuccess('codex', genBeforeReset), false);
  assert.equal(restarted.canExecute('codex', afterExpiry + 1000).allowed, false);

  assert.equal(typeof createFleetModelsModule().getSummary, 'function');
  assert.equal(typeof createUsageEconomicsModule().getSummary, 'function');
});
