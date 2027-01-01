import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSubscriptionExpiry, extractLiveProviderQuota, MAX_FLEET_ACCOUNTS, buildHourlySeries24, buildMultiAccountPoolSummary,
  buildWaveCostBreakdown, normalizeFleetAccount, normalizeFleetAccountsList,
} from '../src/core/multi-account-telemetry.mjs';
import {
  handleFleetEconomicsAction,
  renderFleetEconomicsPanel,
  renderFleetHeroCard,
  renderHourlyChartSvg,
} from '../src/ui/views/fleet-economics-panel.mjs';
import { buildFleetAnalytics, createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';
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
  assert.ok(linear.includes('id="fleet-economics-panel"') && linear.includes('fc-bar-val') && !linear.includes('style='));
  const widths = (html) => [...html.matchAll(/class="progress-fill[^"]*"[^>]*width="([\d.]+)"/g)].slice(0, 2).map((m) => Number(m[1]));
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

test('T-513: executive cockpit per-period breakdown, low-quota danger class, tabs, composition bars, hero card, and actions', async () => {
  const mk = (t, u, c, o) => ({ totalTokens: t, uncachedInputTokens: u, cachedInputTokens: c, outputTokens: o });
  const pool = buildMultiAccountPoolSummary({
    byProvider: {
      codex: {
        displayName: 'Codex',
        windows: {
          lastHour: mk(1000, 200, 700, 100),
          today: mk(5000, 1000, 3500, 500),
          week: mk(12000, 2000, 9000, 1000),
          month: mk(20000, 4000, 14000, 2000),
          allTime: mk(50000, 10000, 35000, 5000),
        },
        quota: { primary: { remainingPercent: 15, resetsAtIso: '2026-12-23T15:00:00Z' } },
      },
      qoder: {
        displayName: 'Qoder',
        windows: {
          lastHour: mk(0, 0, 0, 0),
          today: mk(2000, 500, 1300, 200),
          week: mk(2000, 500, 1300, 200),
          month: mk(2000, 500, 1300, 200),
          allTime: mk(2000, 500, 1300, 200),
        },
        quota: { remainingPercent: 20, lowestQuotaPercent: 80 },
      },
    },
    customAccounts: [
      { id: 'xss-acc', providerId: 'codex', providerName: XSS, label: XSS, enabled: true, limitPct: 12, tokens: { lastHour: 0, today: 0, week: 0, month: 0, allTime: 0 } },
      { id: 'custom-only-1', providerId: 'custom-ai', providerName: 'CustomAI', label: 'Custom #1', enabled: true, limitPct: 90, tokens: { lastHour: 100, today: 500, week: 500, month: 500, allTime: 500 } },
      { id: 'proto-evil', providerId: '__proto__', providerName: 'Evil', label: 'Evil', enabled: true, limitPct: 50, tokens: { lastHour: 0, today: 1, week: 1, month: 1, allTime: 1 } },
      { id: 'ctor-evil', providerId: 'constructor', providerName: 'Ctor', label: 'Ctor', enabled: true, limitPct: 50, tokens: { lastHour: 0, today: 1, week: 1, month: 1, allTime: 1 } },
    ],
  });

  // 1. Per-period breakdown, qoder precedence, custom-only breakdown, and prototype-key safety
  assert.equal(pool.byProvider.codex.breakdownByPeriod.lastHour.uncached, 200);
  assert.equal(pool.byProvider.codex.breakdownByPeriod.month.cached, 14000);
  assert.equal(pool.byProvider.codex.breakdownByPeriod.today.cacheHitPercent, 77.8);
  assert.equal(pool.byProvider.qoder.avgRemainingPercent, 20);
  assert.equal(pool.byProvider['custom-ai'].breakdownByPeriod.today.uncached, 500);
  assert.equal(Object.getPrototypeOf(pool.byProvider), null);
  assert.equal(Object.hasOwn(pool.byProvider, '__proto__'), false);
  assert.equal(Object.hasOwn(pool.byProvider, 'constructor'), false);
  assert.equal(renderHourlyChartSvg(null).includes('<svg'), false);

  const usage = {
    multiAccountPool: pool,
    totals: { today: { totalTokens: 7000, cacheHitPercent: 76.2, cacheSavingsUsd: 1.25 } },
    waveTelemetry: {
      waves: [{ id: 'T-513', label: 'Cockpit', itemsCount: 2, waveTokens: 7000, avgTokensPerTask: 3500, runs: 2, byProvider: { codex: 5000, qoder: 2000 } }],
      summary: { avgPerTask: 3500, avgPerWave: 7000, taskCount: 2, totalTokens: 7000 },
      backgroundDesktopSessions: [],
    },
    hourlySeries: Array.from({ length: 24 }, (_, i) => ({ label: `${String(i).padStart(2, '0')}:00`, totalTokens: i === 10 ? 5000 : 0, byProvider: i === 10 ? { codex: 5000 } : {} })),
  };

  // 2. Low-quota danger classes (never fill-err / pill-err), signature colors, and a11y
  const panelHtml = renderFleetEconomicsPanel(usage, { usagePeriod: 'today', fleetTab: 'overview', fleetBarMode: 'composition' });
  assert.ok(panelHtml.includes('fill-danger') && panelHtml.includes('pill-danger'));
  assert.equal(panelHtml.includes('fill-err') || panelHtml.includes('pill-err'), false);
  assert.ok(panelHtml.includes('#2563eb') && panelHtml.includes('fc-stack'));
  assert.ok(panelHtml.includes('role="group"') && panelHtml.includes('aria-pressed="true"'));
  assert.ok(panelHtml.includes('role="progressbar"') && panelHtml.includes('scope="col"'));
  assert.ok(/aria-label="Остаток пула лимитов: \d+%"/.test(panelHtml));
  assert.ok(panelHtml.includes('data-action="export-fleet-pool-json"'));
  assert.equal(panelHtml.includes(XSS), false);

  // 3. Subtab isolation (waves tab shows wave bars and hides account table)
  const wavesHtml = renderFleetEconomicsPanel(usage, { fleetTab: 'waves' });
  assert.ok(wavesHtml.includes('fc-wbar') && !wavesHtml.includes('Мультиаккаунтный пул'));

  // 4. Mission Control Hero Card
  const heroHtml = renderFleetHeroCard(usage, { usagePeriod: 'today', fleetScale: 'log' });
  assert.ok(heroHtml.includes('id="fleet-hero-card"') && heroHtml.includes('<svg'));
  assert.ok(heroHtml.includes('data-action="switch-tab" data-tab="usage-economics"'));
  assert.ok(heroHtml.includes('#2563eb') && !heroHtml.includes(XSS));

  // 5. New actions in handleFleetEconomicsAction
  const st = {};
  let renders = 0;
  const r = () => { renders += 1; };
  assert.equal(await handleFleetEconomicsAction('set-fleet-tab', { dataset: { tab: 'limits' } }, { state: st, render: r }), true);
  assert.equal(st.fleetTab, 'limits');
  assert.equal(await handleFleetEconomicsAction('set-fleet-bar-mode', { dataset: { mode: 'composition' } }, { state: st, render: r }), true);
  assert.equal(st.fleetBarMode, 'composition');
  assert.equal(renders, 2);
});

test('T-532: dual-window hourly/weekly bottleneck, subscription expiry status, accountName, and set_provider_meta auth/schema', async () => {
  const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);
  const win = { lastHour: { totalTokens: 0 }, today: { totalTokens: 100 }, week: { totalTokens: 100 }, month: { totalTokens: 100 }, allTime: { totalTokens: 100 } };
  const pool = buildMultiAccountPoolSummary({
    byProvider: {
      codex: {
        displayName: 'Codex',
        accountName: 'dev@openai.test',
        windows: win,
        quota: {
          primary: { remainingPercent: 90, resetsAtIso: '2026-12-24T17:00:00Z' },
          secondary: { remainingPercent: 7, resetsAtIso: '2026-12-28T00:00:00Z' },
        },
      },
    },
    providerMeta: {
      codex: {
        subscriptionExpiresAt: '2026-12-26',
      },
    },
    subWarnDays: 7,
    subCritDays: 3,
    nowMs,
  });

  const cx = pool.byProvider.codex;
  assert.equal(cx.accountName, 'dev@openai.test');
  assert.equal(cx.hourlyRemainingPercent, 90);
  assert.equal(cx.weeklyRemainingPercent, 7);
  assert.equal(cx.avgRemainingPercent, 7);
  assert.equal(cx.bottleneckWindow, 'weekly');
  assert.equal(cx.subscriptionExpiresAt, '2026-12-26');
  assert.equal(cx.subscriptionStatus, 'crit');
  assert.equal(cx.daysUntilExpiry, 3);
  assert.equal(pool.poolSummary.expiringSubscriptionsCount, 1);

  let cfg = { fleetAccounts: [], providerMeta: {}, limitAlertThresholds: { warnPct: 20, critPct: 10, subWarnDays: 7, subCritDays: 3 } };
  const store = {
    readControlConfig: async () => structuredClone(cfg),
    mutateControlConfig: async (fn) => { const next = structuredClone(cfg); fn(next); cfg = next; return structuredClone(cfg); },
    appendOperatorAudit: async () => {},
  };
  const registry = new ModuleRegistry([createUsageEconomicsModule()]);
  const ctx = { store, sessionToken: 'tok-meta' };

  await assert.rejects(
    () => registry.invokeTool('app_fleet_accounts', { action: 'set_provider_meta', providerId: 'codex', providerMeta: { accountName: 'a' } }, { store }),
    /WRITE_ACTION_UNAUTHORIZED:app_fleet_accounts/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_fleet_accounts', { action: 'set_provider_meta', providerId: 'codex', providerMeta: { bogus: 1 }, _appToken: 'tok-meta' }, ctx),
    /UNKNOWN_PROPERTY:providerMeta\.bogus/,
  );
  const res = await registry.invokeTool('app_fleet_accounts', {
    action: 'set_provider_meta',
    providerId: 'codex',
    providerMeta: { accountName: 'owner@work.test', subscriptionExpiresAt: '2027-01-15', hourlyLimitPct: 80, weeklyLimitPct: 12 },
    _appToken: 'tok-meta',
  }, ctx);
  assert.equal(res.ok, true);
  assert.equal(cfg.providerMeta.codex.accountName, 'owner@work.test');
  assert.equal(cfg.providerMeta.codex.subscriptionExpiresAt, '2027-01-15');
  assert.equal(cfg.providerMeta.codex.weeklyLimitPct, 12);
});

test('T-559: model and provider overlap counts ARBITER once for tokens, cost and savings', () => {
  const windows = (n) => ({ allTime: { totalTokens: n, estimatedApiCostUsd: n, cacheSavingsUsd: n } });
  const { leaderboard } = buildFleetAnalytics({
    adapters: { all: { demo: { defaultChannel: 'API', models: [{ id: 'm' }] } } },
    snap: { byProvider: { demo: { windows: windows(3) } },
      modelsBreakdown: [{ providerId: 'demo', modelId: 'm', windows: windows(7) }] },
    arbiterLedger: { telemetryRows: [{ providerId: 'demo', modelId: 'm', channel: 'API',
      totalTokens: 2, costUsdTotal: 2, cacheSavingsTotal: 2 }] },
  });
  const [row] = leaderboard;
  // T-618 / IMP-0351: session (7) and ARBITER (2) are deduplicated via Math.max(7, 2) = 7, never summed
  assert.deepEqual([row.totalTokens, row.costUsd, row.cacheSavingsUsd], [7, 7, 7]);
});

test('T-559: reset priority, expiry units and explicit account cache percentages', () => {
  const nowMs = Date.parse('2026-01-01T00:00:00Z');
  const at = (h) => new Date(nowMs + h * 3600000).toISOString();
  const quota = { lowestQuotaPercent: 10, resetsAtIso: at(4), resetTime: at(72) };
  for (const id of ['qoder', 'antigravity', 'demo']) {
    assert.equal(extractLiveProviderQuota(id, { quota }, nowMs).hourlyResetIso, at(4));
  }
  assert.equal(computeSubscriptionExpiry(at(5), { nowMs }).expiryLabel, '5ч');
  assert.equal(computeSubscriptionExpiry(at(24), { nowMs }).expiryLabel, '1д');
  const pool = buildMultiAccountPoolSummary({
    byProvider: { demo: { windows: { today: { cachedInputTokens: 10, cacheHitPercent: 0 } } } },
    customAccounts: [{ id: 'extra', providerId: 'extra', tokens: { today: 3 }, cacheHitPercent: 42.5 }],
  });
  assert.equal(pool.byProvider.demo.cacheHitPercent, 0);
  assert.equal(pool.byProvider.extra.cacheHitPercent, 42.5);
  assert.equal(pool.byProvider.extra.breakdownByPeriod.today.cacheHitPercent, 42.5);
});
