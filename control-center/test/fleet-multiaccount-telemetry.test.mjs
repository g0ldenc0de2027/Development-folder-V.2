import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_FLEET_ACCOUNTS, buildHourlySeries24, buildMultiAccountPoolSummary,
  buildWaveCostBreakdown, normalizeFleetAccount, normalizeFleetAccountsList,
} from '../src/core/multi-account-telemetry.mjs';
import { renderFleetEconomicsPanel, renderHourlyChartSvg } from '../src/ui/views/fleet-economics-panel.mjs';
import { createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';
import { ModuleRegistry } from '../src/modules/registry.mjs';

const XSS = '<script>alert(1)</script>';
const NOW = new Date(2026, 11, 22, 15, 30, 0).getTime();
const rec = (providerId, tsMs, tokens, extra = {}) => ({
  providerId, modelId: 'default', tsMs, waveId: extra.waveId || null, taskId: extra.taskId || null,
  usage: { totalTokens: tokens, uncachedInputTokens: tokens, cachedInputTokens: 0, outputTokens: 0 }, ...extra,
});

test('T-496-1: normalizeFleetAccount validates id, clamps limitPct and defaults bad token counters', () => {
  assert.equal(MAX_FLEET_ACCOUNTS, 64);
  const valid = normalizeFleetAccount({
    id: 'Ag-2', providerId: 'antigravity', providerName: 'Antigravity', label: 'Antigravity #2',
    limitPct: 150, tokens: { lastHour: -5, today: NaN, week: 12, month: -3, allTime: 900 },
  });
  assert.ok(valid);
  assert.equal(valid.id, 'ag-2');
  assert.equal(valid.limitPct, 100);
  assert.deepEqual(valid.tokens, { lastHour: 0, today: 0, week: 12, month: 0, allTime: 900 });
  assert.equal(normalizeFleetAccount({ id: 'x', providerId: 'codex', limitPct: -20 }).limitPct, 0);
  for (const badId of ['', '   ', '../escape', 'a/b', 'bad id', '..']) {
    assert.equal(normalizeFleetAccount({ id: badId, providerId: 'codex' }), null, `id=${badId}`);
  }
  const list = normalizeFleetAccountsList([
    { id: 'dup', providerId: 'antigravity', label: 'first' },
    { id: 'dup', providerId: 'codex', label: 'second' },
    { id: '../evil', providerId: 'codex' },
    ...Array.from({ length: 70 }, (_, i) => ({ id: `acc-${i}`, providerId: 'codex' })),
  ]);
  assert.equal(list.length, MAX_FLEET_ACCOUNTS);
  assert.equal(list.filter((a) => a.id === 'dup').length, 1);
  assert.equal(list.find((a) => a.id === 'dup').label, 'first');
  assert.equal(list.some((a) => /[/.]/.test(a.id) && a.id.includes('..')) || list.some((a) => a.id.includes('/')), false);
});

test('T-496-2: buildHourlySeries24 returns 24 local-hour buckets and ignores records older than 24h', () => {
  const series = buildHourlySeries24([
    rec('antigravity', NOW - 30 * 60_000, 1000),
    rec('codex', NOW - 90 * 60_000, 2000),
    rec('codex', NOW - 26 * 60 * 60_000, 999_999),
  ], NOW);
  assert.equal(series.length, 24);
  const total = series.reduce((s, b) => s + Number(b.totalTokens || 0), 0);
  assert.equal(total, 3000);
  const bucket = (h) => series.find((b) => String(b.label || '').includes(`${h}:00`));
  const hh = String(new Date(NOW).getHours()).padStart(2, '0');
  const prev = String(new Date(NOW - 60 * 60_000).getHours()).padStart(2, '0');
  assert.equal(bucket(hh).totalTokens, 1000);
  assert.equal(bucket(hh).byProvider.antigravity, 1000);
  assert.equal(bucket(prev).totalTokens, 2000);
  assert.equal(bucket(prev).byProvider.codex, 2000);
});

test('T-496-3: buildWaveCostBreakdown groups waves and separates >100M desktop monoliths', () => {
  const out = buildWaveCostBreakdown({
    records: [
      rec('antigravity', NOW - 60_000, 1000, { waveId: 'W1', taskId: 't1' }),
      rec('codex', NOW - 120_000, 3000, { waveId: 'W1', taskId: 't2' }),
      rec('antigravity', NOW - 180_000, 6000, { waveId: 'W2', taskId: 't3' }),
      rec('antigravity', NOW - 240_000, 150_000_000, { waveId: 'W1', taskId: 'bg' }),
    ],
    arbiterLedger: null,
  });
  assert.equal(out.backgroundDesktopSessions.length, 1);
  assert.equal(out.backgroundDesktopSessions[0].tokens, 150_000_000);
  const w1 = out.waves.find((w) => w.id === 'W1');
  const w2 = out.waves.find((w) => w.id === 'W2');
  assert.equal(w1.waveTokens, 4000);
  assert.equal(w1.avgTokensPerTask, 2000);
  assert.equal(w2.waveTokens, 6000);
  assert.equal(w2.avgTokensPerTask, 6000);
  assert.equal(out.summary.taskCount, 3);
  assert.ok(Math.abs(out.summary.avgPerTask - 10000 / 3) < 1);
  assert.equal(out.summary.avgPerWave, 5000);
  assert.equal(out.summary.avgPerTask < 100_000_000, true);
});

function poolFixtures() {
  const b = (t) => ({ totalTokens: t, uncachedInputTokens: t, cachedInputTokens: 0, outputTokens: 0 });
  const win = (t) => ({ lastHour: b(t), today: b(t), week: b(t), month: b(t), allTime: b(t) });
  const acc = (id, providerId, label, limitPct, today, enabled = true) => ({
    id, providerId, providerName: label, label, enabled, limitPct,
    tokens: { lastHour: 100, today, week: today, month: today, allTime: today },
  });
  return {
    byProvider: {
      antigravity: {
        displayName: 'Antigravity', windows: win(5000),
        quota: { planStatus: 'Pro', modelsWithQuota: [{ label: 'Gemini', remainingPercent: 80 }, { label: 'Claude', remainingPercent: 60 }] },
      },
      codex: {
        displayName: 'Codex', windows: win(7000),
        quota: { primary: { remainingPercent: 50, resetsAtIso: '2026-12-22T20:00:00Z' }, secondary: { remainingPercent: 75 } },
      },
    },
    customAccounts: [
      acc('ag-2', 'antigravity', 'Antigravity #2', 40, 1100),
      acc('codex-2', 'codex', 'Codex #2', 30, 2200),
      acc('custom-ai', 'custom-ai', 'Custom AI', 70, 550),
      acc('disabled', 'antigravity', 'Disabled', 0, 99_999_999, false),
    ],
  };
}

test('T-496-4: buildMultiAccountPoolSummary merges primary and custom accounts, excludes disabled', () => {
  const { byProvider, customAccounts } = poolFixtures();
  const pool = buildMultiAccountPoolSummary({ byProvider, customAccounts });
  assert.equal(pool.accounts.length, 6);
  assert.equal(pool.accounts.filter((a) => a.primary).length, 2);
  for (const label of ['Antigravity #2', 'Codex #2', 'Custom AI']) {
    assert.equal(pool.accounts.some((a) => a.label === label), true);
  }
  assert.equal(pool.accounts.find((a) => a.id === 'antigravity-primary').limitPct, 80);
  assert.equal(pool.accounts.find((a) => a.id === 'codex-primary').limitPct, 50);
  const enabled = pool.accounts.filter((a) => a.enabled !== false);
  assert.equal(pool.totals.today, enabled.reduce((s, a) => s + Number(a.tokens.today), 0));
  assert.equal(pool.totals.today < 99_999_999, true);
  assert.equal(pool.poolSummary.enabledAccounts, 5);
  assert.equal(pool.poolSummary.totalAccounts, 6);
  assert.equal(pool.poolSummary.providersWithQuota, 3);
  assert.equal(pool.poolSummary.avgRemainingPercent, 56.7);
  assert.equal(pool.byProvider.antigravity.enabledAccountCount, 2);
  assert.equal(pool.byProvider.antigravity.tokens.today, 6100);
  assert.equal(pool.byProvider.codex.tokens.today, 9200);
});

function usageFixture() {
  const pool = buildMultiAccountPoolSummary(poolFixtures());
  pool.accounts = pool.accounts.map((a) => (a.label === 'Antigravity #2' ? { ...a, label: XSS, providerName: XSS } : a));
  return {
    multiAccountPool: pool,
    waveTelemetry: {
      waves: [{ id: 'W1', label: 'Wave 1', itemsCount: 2, waveTokens: 4000, avgTokensPerTask: 2000, runs: 2, byProvider: { antigravity: 1000, codex: 3000 } }],
      summary: { avgPerTask: 2000, avgPerWave: 4000, taskCount: 2, totalTokens: 4000 },
      backgroundDesktopSessions: [],
    },
    hourlySeries: Array.from({ length: 24 }, (_, i) => ({
      label: i === 0 ? XSS : `${String(i).padStart(2, '0')}:00`,
      totalTokens: i === 5 ? 1000 : 100,
      byProvider: i === 0 ? { [XSS]: 100 } : { antigravity: 100 },
    })),
    totals: { today: { totalTokens: 4000, cacheHitPercent: 12 } },
  };
}

test('T-496-5: fleet panel renders nowrap bars, log vs linear widths, escaped labels and 24h SVG', () => {
  const usage = usageFixture();
  const linear = renderFleetEconomicsPanel(usage, { fleetScale: 'linear' });
  const logs = renderFleetEconomicsPanel(usage, { fleetScale: 'log' });
  assert.ok(linear.includes('id="fleet-economics-panel"') && linear.includes('white-space:nowrap'));
  const widths = (html) => [...html.matchAll(/class="progress-fill[^"]*" style="width:([\d.]+)%/g)].slice(0, 2).map((m) => Number(m[1]));
  const [linBig, linSmall] = widths(linear);
  const [logBig, logSmall] = widths(logs);
  assert.ok(linBig > linSmall && logBig > logSmall && logSmall > linSmall, `lin=${linSmall} log=${logSmall}`);
  assert.equal(linear.includes(XSS), false);
  assert.equal(logs.includes(XSS), false);
  assert.ok(linear.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(linear.includes('data-action="set-usage-period"') && linear.includes('data-action="set-fleet-scale"'));
  const svg = renderHourlyChartSvg(usage.hourlySeries);
  assert.ok(svg.startsWith('<svg') && !svg.includes(XSS));
  assert.ok(svg.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  const sizes = [...svg.matchAll(/font-size="(\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(sizes.length > 0 && Math.min(...sizes) >= 12, true);
  assert.equal((svg.match(/rx="2"/g) || []).length, 24);
  assert.equal(renderHourlyChartSvg([]).includes('<svg'), false);
});

test('T-496-6: app_fleet_accounts enforces _appToken, strict schema and store persistence', async () => {
  let cfg = { fleetAccounts: [] };
  const store = {
    readControlConfig: async () => structuredClone(cfg),
    mutateControlConfig: async (fn) => { const next = structuredClone(cfg); fn(next); cfg = next; return structuredClone(cfg); },
    appendOperatorAudit: async () => {},
  };
  const registry = new ModuleRegistry([createUsageEconomicsModule()]);
  const ctx = { store, sessionToken: 'tok-fleet' };
  const account = {
    id: 'ag-2', providerId: 'antigravity', providerName: 'Antigravity', label: 'Antigravity #2',
    enabled: true, limitPct: 45, tokens: { lastHour: 10, today: 100, week: 100, month: 100, allTime: 100 },
  };
  const listed = await registry.invokeTool('app_fleet_accounts', { action: 'list' }, { store });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.accounts, []);
  await assert.rejects(
    () => registry.invokeTool('app_fleet_accounts', { action: 'upsert', account }, { store }),
    /WRITE_ACTION_UNAUTHORIZED:app_fleet_accounts/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_fleet_accounts', { action: 'upsert', account, bogus: 1, _appToken: 'tok-fleet' }, ctx),
    /UNKNOWN_PROPERTY:bogus/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_fleet_accounts', { action: 'upsert', account: { ...account, bogus: 1 }, _appToken: 'tok-fleet' }, ctx),
    /UNKNOWN_PROPERTY:account\.bogus/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_fleet_accounts', { action: 'upsert', account: { ...account, id: 'antigravity-primary' }, _appToken: 'tok-fleet' }, ctx),
    /RESERVED_FLEET_ACCOUNT_ID/,
  );
  const saved = await registry.invokeTool('app_fleet_accounts', { action: 'upsert', account, _appToken: 'tok-fleet' }, ctx);
  assert.equal(saved.ok, true);
  assert.equal(cfg.fleetAccounts.length, 1);
  assert.equal(cfg.fleetAccounts[0].id, 'ag-2');
  const after = await registry.invokeTool('app_fleet_accounts', { action: 'list' }, { store });
  assert.equal(after.accounts.length, 1);
  assert.equal(after.accounts[0].label, 'Antigravity #2');
});
