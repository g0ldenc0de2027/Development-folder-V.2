import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildRecentIanaDayKeys,
  formatIanaDayKey,
  formatIanaHourKey,
  getIanaDayStartMs,
  resolveBucketTimezone,
  resolvePricingRate,
} from '../src/core/telemetry-pricing.mjs';
import { collectAllTelemetry } from '../src/core/telemetry-collector.mjs';
import { createPricingService, validatePricingCatalog } from '../src/core/pricing-service.mjs';
import {
  analyzeRepoStructuralDiff,
  computeBlastRadius,
  detectLanguageFromPath,
} from '../src/core/pr-structural-diff.mjs';
import {
  createPersistentLlmCircuitBreaker,
  resolveCircuitBreakerStatePath,
} from '../src/core/llm-circuit-breaker-store.mjs';
import { createFleetModelsModule } from '../src/modules/fleet-models.mjs';
import { createPrReleaseGateModule } from '../src/modules/pr-release-gate.mjs';
import { createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT ? path.resolve(process.env.DF_CONTROL_V2_ROOT) : path.resolve(CC_ROOT, '..');

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('T-606 IANA BucketTimezone handles DST spring-forward, fall-back, invalid fallback, and 14 unique day keys', () => {
  assert.equal(resolveBucketTimezone('Europe/Moscow'), 'Europe/Moscow');
  assert.equal(resolveBucketTimezone('America/New_York'), 'America/New_York');
  const invalidFallback = resolveBucketTimezone('Invalid/Nowhere_Zone');
  assert.ok(typeof invalidFallback === 'string' && invalidFallback.length > 0 && invalidFallback !== 'Invalid/Nowhere_Zone');

  // America/New_York spring-forward: 2026-03-08 (23-hour local day)
  const springStart = getIanaDayStartMs(Date.parse('2026-03-08T18:00:00Z'), 'America/New_York');
  const nextAfterSpring = getIanaDayStartMs(Date.parse('2026-03-09T18:00:00Z'), 'America/New_York');
  assert.equal((nextAfterSpring - springStart) / 3_600_000, 23);
  assert.equal(formatIanaDayKey(springStart, 'America/New_York'), '2026-03-08');
  assert.equal(formatIanaHourKey(Date.parse('2026-03-08T08:30:00Z'), 'America/New_York'), '2026-03-08T04');

  // America/New_York fall-back: 2026-11-01 (25-hour local day)
  const fallStart = getIanaDayStartMs(Date.parse('2026-11-01T18:00:00Z'), 'America/New_York');
  const nextAfterFall = getIanaDayStartMs(Date.parse('2026-11-02T18:00:00Z'), 'America/New_York');
  assert.equal((nextAfterFall - fallStart) / 3_600_000, 25);

  const dayKeys = buildRecentIanaDayKeys(Date.parse('2026-03-10T15:00:00Z'), 14, 'America/New_York');
  assert.equal(dayKeys.length, 14);
  assert.equal(new Set(dayKeys).size, 14);
  assert.equal(dayKeys[13], '2026-03-10');
  assert.deepEqual(dayKeys, [...dayKeys].sort());
});

test('T-606 collectAllTelemetry exposes pinned bucketTimezone', async () => {
  await withTempDir('df-t606-tz-', async (tmp) => {
    const snap = await collectAllTelemetry({
      store: null,
      adapters: { all: {} },
      controlConfig: { timezone: 'Europe/Moscow' },
      codexHome: path.join(tmp, 'empty-codex'),
      claudeHome: path.join(tmp, 'empty-claude'),
      nowMs: Date.parse('2026-06-15T12:00:00Z'),
    });
    assert.equal(snap.bucketTimezone, 'Europe/Moscow');
    assert.equal(snap.dailySeries.length, 14);
    assert.equal(snap.hourlySeries.length, 24);
  });
});

test('T-606 PricingService preserves lastGoodCatalog on failure/invalid payload and blocks paid fallback when freeOnly', async () => {
  assert.equal(validatePricingCatalog(null).ok, false);
  assert.equal(validatePricingCatalog({ rates: {} }).ok, false);
  assert.equal(validatePricingCatalog({ rates: { 'a:b': { inputPer1M: -1 } } }).ok, false);

  await withTempDir('df-t606-price-', async (tmp) => {
    const cachePath = path.join(tmp, 'pricing-cache.json');
    const goodCatalog = {
      schemaVersion: 1,
      currency: 'USD',
      rates: {
        'demo:model-a': { inputPer1M: 1.5, cachedInputPer1M: 0.2, outputPer1M: 4.0 },
        'demo:default': { inputPer1M: 2.0, cachedInputPer1M: 0.5, outputPer1M: 6.0 },
      },
    };
    const svc = createPricingService({ cachePath, initialCatalog: goodCatalog });

    const failThrow = await svc.refresh({ fetcher: async () => { throw new Error('NETWORK_DOWN'); } });
    assert.equal(failThrow.ok, false);
    assert.equal(failThrow.stale, true);
    assert.equal(failThrow.preservedPrevious, true);
    assert.deepEqual(failThrow.catalog, goodCatalog);

    const failEmpty = await svc.refresh({ fetcher: async () => ({ rates: {} }) });
    assert.equal(failEmpty.ok, false);
    assert.equal(failEmpty.preservedPrevious, true);
    assert.deepEqual(svc.getCatalog().catalog, goodCatalog);

    const updated = {
      schemaVersion: 1,
      currency: 'USD',
      rates: {
        'demo:model-a': { inputPer1M: 1.0, cachedInputPer1M: 0.1, outputPer1M: 3.0 },
        'demo:default': { inputPer1M: 2.0, cachedInputPer1M: 0.5, outputPer1M: 6.0 },
      },
    };
    const okRes = await svc.refresh({ fetcher: async () => updated });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.stale, false);
    assert.equal(okRes.rateCount, 2);
    const onDisk = JSON.parse(await fs.readFile(cachePath, 'utf8'));
    assert.equal(onDisk.rates['demo:model-a'].inputPer1M, 1.0);

    const blocked = resolvePricingRate({
      providerId: 'demo',
      modelId: 'unknown-free-model',
      pricingCatalog: updated,
      freeOnly: true,
      allowPaidFallback: false,
    });
    assert.equal(blocked.blockedPaidFallback, true);
    assert.equal(blocked.rateSource, 'paid_fallback_blocked');
  });
});

test('T-606 pr-structural-diff analyzes real git diff + SQLite code-graph blast radius and wires into pr-release-gate', async () => {
  assert.equal(detectLanguageFromPath('src/app.mjs'), 'js');
  assert.equal(detectLanguageFromPath('README.md'), null);
  assert.deepEqual(
    computeBlastRadius(['src/core.mjs'], [
      { fromFile: 'src/mid.mjs', toFile: 'src/core.mjs' },
      { fromFile: 'src/top.mjs', toFile: 'src/mid.mjs' },
    ]),
    ['src/mid.mjs', 'src/top.mjs'],
  );

  await withTempDir('df-t606-diff-', async (tmp) => {
    const cleanGitEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|CEILING_DIRECTORIES|CONFIG(?:_COUNT|_KEY_\d+|_VALUE_\d+|_PARAMETERS)?)$/i.test(k)) {
        continue;
      }
      cleanGitEnv[k] = v;
    }
    const gitOpts = { cwd: tmp, env: cleanGitEnv, stdio: 'ignore' };
    execFileSync('git', ['init'], gitOpts);
    execFileSync('git', ['config', 'user.email', 'test@example.com'], gitOpts);
    execFileSync('git', ['config', 'user.name', 'Test User'], gitOpts);
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], gitOpts);

    await fs.mkdir(path.join(tmp, 'src'), { recursive: true });
    await fs.mkdir(path.join(tmp, '.index'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'src', 'semantic.mjs'), 'export const x = (a + b) * c;\n');
    await fs.writeFile(path.join(tmp, 'src', 'format.mjs'), 'export const y = 1;\n');
    await fs.writeFile(path.join(tmp, 'src', 'consumer.mjs'), "import { x } from './semantic.mjs';\nconsole.log(x);\n");
    execFileSync('git', ['add', '.'], gitOpts);
    execFileSync('git', ['-c', 'core.hooksPath=', 'commit', '-m', 'init'], gitOpts);

    // Commit 2: semantic delimiter shift + formatting-only whitespace change
    await fs.writeFile(path.join(tmp, 'src', 'semantic.mjs'), 'export const x = a + (b * c);\n');
    await fs.writeFile(path.join(tmp, 'src', 'format.mjs'), 'export   const   y = 1;\n');
    execFileSync('git', ['add', '.'], gitOpts);
    execFileSync('git', ['-c', 'core.hooksPath=', 'commit', '-m', 'change'], gitOpts);

    const db = new DatabaseSync(path.join(tmp, '.index', 'code-graph.sqlite'));
    db.exec('CREATE TABLE edges (from_file TEXT, to_file TEXT);');
    db.prepare('INSERT INTO edges (from_file, to_file) VALUES (?, ?)').run('src/consumer.mjs', 'src/semantic.mjs');
    db.close();

    const diff = await analyzeRepoStructuralDiff({ repoRoot: tmp });
    assert.equal(diff.available, true);
    assert.equal(diff.mode, 'last_commit_diff');
    assert.equal(diff.filesAnalyzed, 2);
    assert.equal(diff.semanticChangesCount, 1);
    assert.equal(diff.formattingOnlyCount, 1);
    assert.ok(diff.delimiterBoundaryShifts > 0);
    assert.equal(diff.codeGraphAvailable, true);
    assert.deepEqual(diff.blastRadiusFiles, ['src/consumer.mjs']);

    const mod = createPrReleaseGateModule();
    const summary = await mod.getSummary({
      options: { skipExternalPrFetch: true },
      roots: { v2Root: tmp },
    });
    assert.equal(summary.data.structuralDiffSummary.available, true);
    assert.notEqual(summary.data.structuralDiffSummary.mode, 'awaiting_pr_diff');
    assert.equal(summary.data.structuralDiffSummary.checker, 'analyzeRepoStructuralDiff');
  });
});

test('T-606 persistent LLM circuit breaker survives restart, prunes expired entries, and exposes snapshots in modules', async () => {
  await withTempDir('df-t606-cb-', async (tmp) => {
    const statePath = path.join(tmp, 'cb-state.json');
    const resolved = resolveCircuitBreakerStatePath();
    assert.ok(resolved.endsWith('llm-circuit-breaker.json'));

    const t0 = 1_700_000_000_000;
    const b1 = createPersistentLlmCircuitBreaker({ statePath, nowFn: () => t0 });
    const trip = b1.recordFailure('codex', { httpStatus: 429, stderr: 'rate limit' }, t0);
    assert.equal(trip.tripped, true);

    // Fresh instance simulates process restart within cooldown window
    const b2 = createPersistentLlmCircuitBreaker({ statePath, nowFn: () => t0 + 10_000 });
    const snap = b2.getSnapshot(t0 + 10_000);
    assert.equal(snap.codex?.open, true);
    assert.ok(snap.codex.retryAfterMs > 0);

    // Fresh instance after cooldown expired prunes entry cleanly
    const b3 = createPersistentLlmCircuitBreaker({ statePath, nowFn: () => t0 + 120_000 });
    assert.equal(b3.getSnapshot(t0 + 120_000).codex, undefined);
    assert.equal(b3.canExecute('codex', t0 + 120_000).allowed, true);
    assert.equal(b3.getSnapshot(t0 + 120_000).codex.open, false);

    const fleetMod = createFleetModelsModule();
    const econMod = createUsageEconomicsModule();
    assert.equal(typeof fleetMod.getSummary, 'function');
    assert.equal(typeof econMod.getSummary, 'function');
  });
});

test('T-606 esm-export-graph catches unused exports, ignores comments/strings, handles dynamic imports, and passes live repo', async () => {
  const graphUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'esm-export-graph.mjs')).href;
  const { buildEsmExportGraph } = await import(graphUrl);
  const swUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-no-shelfware.mjs')).href;
  const { scanNoShelfware } = await import(swUrl);

  await withTempDir('df-t606-esm-', async (tmp) => {
    const coreFile = path.join(tmp, 'src', 'core', 'mod.mjs');
    const prodFile = path.join(tmp, 'src', 'app.mjs');
    const testFile = path.join(tmp, 'test', 'mod.test.mjs');
    await fs.mkdir(path.dirname(coreFile), { recursive: true });
    await fs.mkdir(path.dirname(testFile), { recursive: true });

    await fs.writeFile(coreFile, [
      'export function liveFn() { return 1; }',
      'export function dynFn() { return 2; }',
      'export function deadFn() { return 3; }',
      'export function testOnlyFn() { return 4; }',
    ].join('\n'));
    await fs.writeFile(prodFile, [
      "import { liveFn } from './core/mod.mjs';",
      "const { dynFn } = await import('./core/mod.mjs');",
      '// deadFn mentioned only in comment',
      "const label = 'deadFn mentioned only in string';",
      'export const out = liveFn() + dynFn() + label.length;',
    ].join('\n'));
    await fs.writeFile(testFile, [
      "import { testOnlyFn } from '../src/core/mod.mjs';",
      'testOnlyFn();',
    ].join('\n'));

    const g = buildEsmExportGraph({
      repoRoot: tmp,
      targetFiles: [coreFile],
      prodFiles: [prodFile],
      testFiles: [testFile],
    });
    assert.deepEqual(g.prodUsed.map((x) => x.symbol).sort(), ['dynFn', 'liveFn']);
    assert.deepEqual(g.testOnlyUnreferenced.map((x) => x.symbol), ['testOnlyFn']);
    assert.deepEqual(g.trulyDead.map((x) => x.symbol), ['deadFn']);
  });

  const report = scanNoShelfware(REPO_ROOT, path.join(REPO_ROOT, 'config', 'shelfware-baseline.json'));
  assert.equal(report.status, 'pass', JSON.stringify(report.regressions));
  assert.equal(report.totals.trulyDeadExportsCount, 0, JSON.stringify(report.unusedExports));
  assert.equal(report.totals.unusedExportsCount, 0);
});
