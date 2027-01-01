import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  createClaimGuard,
  extractLiteralClaims,
  rescueUncoveredProhibitions,
} from '../src/core/claim-grounding.mjs';
import {
  computeIdfBacklinks,
  detectKbContradictions,
  scanCatalogContradictions,
} from '../src/core/kb-contradiction-guard.mjs';
import {
  clearContextXrayCache,
  collectFleetContextXray,
  collectLiveContextXray,
  FLEET_XRAY_ADAPTERS,
  readCodexRolloutXray,
  reconcileContextBreakdown,
} from '../src/core/context-xray.mjs';
import { createCrossIdeHandoffSession } from '../src/core/cross-ide-handoff.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createKnowledgeBaseModule } from '../src/modules/knowledge-base.mjs';
import { renderLocalKbSecondBrainPanel } from '../src/ui/views/local-kb-brain.mjs';
import { renderFleetEconomicsPanel, renderFleetHeroCard } from '../src/ui/views/fleet-economics-panel.mjs';
import { renderAutoCalibratePanel } from '../src/ui/views/operations-telemetry-panels.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const { assertAriaValid, assertNoRawScriptOrHandler } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'dom-contract.mjs')).href
);

const XSS = '<script>alert(1)</script>';
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

test('T-514-1: claim-grounding validates RU/EN claims, declined extensions, and rescues prohibitions/limits', () => {
  const src = 'Запуск выполняется вручную. В прод ещё не запускали. TTL 7 дней, предлагали продлить до 14, но отклонили. Никогда не удаляй резервные копии.';
  const ev = extractLiteralClaims(src, { evidence: true });
  assert.ok(ev.has('manual:positive'));
  assert.ok(ev.has('released:negative'));
  assert.ok(ev.has('duration:day:7'));
  assert.ok(ev.has('duration:day:14:declined'));

  const guard = createClaimGuard(src);
  assert.deepEqual(guard('Выполняется вручную, TTL 7 дней.'), []);
  assert.ok(guard('Система автоматически выкачена в продакшен, TTL 14 дней.').includes('automatic'));
  assert.ok(guard('Система автоматически выкачена в продакшен, TTL 14 дней.').includes('released'));
  assert.ok(guard('Система автоматически выкачена в продакшен, TTL 14 дней.').includes('duration'));

  const rescued = rescueUncoveredProhibitions(src, 'Запуск выполняется вручную.');
  assert.ok(rescued.some((x) => x.kind === 'prohibition' && x.text.includes('Никогда не удаляй')));
  assert.ok(rescued.some((x) => x.kind === 'limit' && x.text.includes('7 дней')));

  const cleanRescued = rescueUncoveredProhibitions('Limit is 30 seconds.', 'Timeout limit is 30 seconds.');
  assert.equal(cleanRescued.length, 0);
});

test('T-514-2: cross-ide-handoff preview attaches read-only groundingCheck without mutating briefSha256', async () => {
  const session = createCrossIdeHandoffSession();
  session.enable();
  const binding = {
    projectId: 'proj-t514',
    repoId: 'repo-t514',
    worktreeId: 'wt-t514',
    taskId: 'T-514',
    branch: 'task/T-514',
    headSha: 'a'.repeat(40),
    allowedIdes: ['codex', 'antigravity'],
    strictLocalOnly: false,
  };
  assert.equal(session.registerBinding(binding).ok, true);
  const srcText = 'Обновление делается вручную. Никогда не пушить напрямую в main.';
  const res = await session.preparePreview({
    projectId: binding.projectId,
    worktreeId: binding.worktreeId,
    taskId: binding.taskId,
    branch: binding.branch,
    headSha: binding.headSha,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [
      {
        id: 'rule-1',
        kind: 'goal_constraint',
        action: 'summarize',
        manualSummary: 'Обновление выполняется автоматически.',
        source: { type: 'fragment', fragmentId: 'f-1', revision: 'r1', content: srcText },
      },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.preview.groundingCheck.clean, false);
  assert.ok(res.preview.groundingCheck.unsupportedClaims.some((u) => u.categories.includes('automatic')));
  assert.ok(res.preview.groundingCheck.rescuedProhibitions.some((r) => r.kind === 'prohibition'));
  assert.equal(typeof res.preview.briefSha256, 'string');
  assert.equal(res.preview.briefSha256.length, 64);
});

test('T-514-3: kb-contradiction-guard detects polarity, kv/numeric conflicts, duplicates, and ranks IDF backlinks', () => {
  const records = [
    {
      id: 'rule-allow',
      kind: 'decision',
      title: 'Разрешено использовать прямой push в ветку релиза',
      status: 'accepted',
      entities: [{ id: 'policy:git' }, { id: 'repo:v2' }],
      relations: [],
      body: 'max_retries = 3\nСм. scripts/df.ps1',
    },
    {
      id: 'rule-forbid',
      kind: 'decision',
      title: 'Запрещено использовать прямой push в ветку релиза',
      status: 'accepted',
      entities: [{ id: 'policy:git' }],
      relations: [],
      body: 'max_retries = 5',
    },
    {
      id: 'rule-dup',
      kind: 'decision',
      title: 'ADR: Разрешено использовать прямой push в ветку релиза',
      status: 'accepted',
      entities: [],
      relations: [],
    },
    {
      id: 'rule-superseded',
      kind: 'decision',
      title: 'Запрещено использовать прямой push в ветку релиза',
      status: 'accepted',
      supersedes: 'rule-allow',
      entities: [],
      relations: [],
    },
    {
      id: 'file-peer',
      kind: 'reference',
      title: 'CLI Reference',
      status: 'accepted',
      entities: [{ id: 'repo:v2' }],
      relations: [],
      body: 'Документация scripts/df.ps1',
    },
    {
      id: 'model-derived',
      kind: 'mental-model',
      title: 'Model',
      status: 'accepted',
      entities: [],
      relations: [],
      derivedFrom: [{ recordId: 'rule-allow' }],
    },
  ];

  const findings = detectKbContradictions(records, records[0]);
  assert.ok(findings.some((f) => f.id === 'rule-forbid' && f.type === 'numeric_or_kv_conflict'));
  assert.ok(findings.some((f) => f.id === 'rule-dup' && f.type === 'duplicate_subject'));
  assert.equal(findings.some((f) => f.id === 'rule-superseded'), false);

  const polarityOnly = detectKbContradictions(
    [
      { id: 'p1', title: 'Использование локального кэша разрешено', status: 'accepted', entities: [] },
      { id: 'p2', title: 'Использование локального кэша запрещено', status: 'accepted', entities: [] },
    ],
    { id: 'p1', title: 'Использование локального кэша разрешено', status: 'accepted', entities: [] },
  );
  assert.equal(polarityOnly[0].type, 'polarity_conflict');

  const scan = scanCatalogContradictions(records);
  assert.ok(scan.count >= 2);

  const backlinks = computeIdfBacklinks(records, records[0]);
  assert.equal(backlinks[0].id, 'model-derived');
  assert.equal(backlinks[0].derivedFrom, true);
  const filePeer = backlinks.find((b) => b.id === 'file-peer');
  assert.ok(filePeer && filePeer.sharedFiles.includes('scripts/df.ps1'));
  assert.ok(filePeer.idfScore > 0);
});

test('T-514-4: app_kb_action contradiction_check is public-read and Second Brain renders contradictions XSS-safely', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-t514-kb-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const recDir = path.join(tmp, 'knowledge', 'records');
  await fs.mkdir(recDir, { recursive: true });
  const b1 = '# Policy A\nmax_retries = 2\n';
  const b2 = '# Policy B\nmax_retries = 9\n';
  await fs.writeFile(path.join(recDir, 'pol-a.md'), b1, 'utf8');
  await fs.writeFile(path.join(recDir, 'pol-b.md'), b2, 'utf8');
  const catalog = {
    schemaVersion: 2,
    projectId: 'e803282e-a9ab-4da7-8579-519e3602f2fa',
    records: [
      { id: 'pol-a', kind: 'decision', title: 'Политика ретраев очереди разрешена', status: 'accepted', path: 'knowledge/records/pol-a.md', contentSha256: sha(b1), entities: [{ id: 'policy:retry' }], relations: [] },
      { id: 'pol-b', kind: 'decision', title: 'Политика ретраев очереди запрещена', status: 'accepted', path: 'knowledge/records/pol-b.md', contentSha256: sha(b2), entities: [{ id: 'policy:retry' }], relations: [] },
    ],
  };
  await fs.writeFile(path.join(tmp, 'knowledge', 'catalog.json'), JSON.stringify(catalog), 'utf8');

  assert.equal(resolveToolAuthClass('app_kb_action', { action: 'contradiction_check' }).authClass, 'public-read');
  const kbMod = createKnowledgeBaseModule();
  const actionTool = kbMod.tools.find((x) => x.name === 'app_kb_action');
  const ctx = { roots: { dataDir: tmp, pluginRoot: tmp, v2Root: tmp, kbRoot: '', kbVaultStatus: 'disconnected' }, store: { appendOperatorAudit: async () => {} } };

  const scanRes = await actionTool.handler({ action: 'contradiction_check' }, ctx);
  assert.equal(scanRes.ok, true);
  assert.equal(scanRes.count, 1);

  const summary = await kbMod.getSummary(ctx);
  assert.equal(summary.data.localKb.contradictions.count, 1);

  const html = renderLocalKbSecondBrainPanel(summary.data.localKb, {
    kbLocalReader: {
      record: { id: 'pol-a', kind: 'decision', title: 'Pol A', status: 'accepted', path: 'knowledge/records/pol-a.md', freshnessStatus: 'fresh', entities: [], relations: [] },
      content: 'body',
      backlinks: [{ id: 'pol-b', kind: 'decision', title: 'Pol B', idfScore: 2.34, sharedFiles: ['scripts/df.ps1'] }],
      contradictions: [{ id: XSS, reason: XSS }],
    },
  });
  assert.ok(html.includes('Конфликтов: 1'));
  assert.ok(html.includes('IDF 2.34'));
  assert.equal(html.includes(XSS), false);
});

test('T-514-5: context-xray handles append, truncate+rewrite, provisional partial lines, compacted reset, and UI render', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-t514-xray-'));
  t.after(() => {
    clearContextXrayCache();
    return fs.rm(tmp, { recursive: true, force: true });
  });

  // Reconciliation math
  const rec = reconcileContextBreakdown({ baseTokens: 100, chatTokens: 200, toolTokens: 300, mediaTokens: 400, toolSteps: 5 }, 500, 1000);
  assert.equal(rec.fillPercent, 50);
  assert.equal(rec.categories.base + rec.categories.chat + rec.categories.tools + rec.categories.media, 500);
  assert.equal(rec.toolSteps, 5);

  const sessDir = path.join(tmp, 'sessions', '2026', '12', '23');
  await fs.mkdir(sessDir, { recursive: true });
  const file = path.join(sessDir, 'rollout-t514.jsonl');
  const lines = [
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'system', content: [{ type: 'text', text: 'sys'.repeat(40) }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'text', text: 'hi '.repeat(60) }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call', arguments: '{"cmd":"ls"}' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { model_context_window: 200000, last_token_usage: { total_tokens: 40000 } } } }),
  ];
  await fs.writeFile(file, `${lines.join('\n')}\n`, 'utf8');

  const x1 = readCodexRolloutXray(file);
  assert.ok(x1 && x1.totalTokens === 40000 && x1.fillPercent === 20 && x1.toolSteps === 1);

  // Append provisional partial line (no trailing LF)
  await fs.appendFile(file, '{"type":"event_msg","payload":{"type":"token_count"', 'utf8');
  const x2 = readCodexRolloutXray(file);
  assert.equal(x2.totalTokens, 40000);

  // Complete partial line + compacted reset
  await fs.writeFile(file, [
    ...lines,
    JSON.stringify({ type: 'compacted', timestamp: '2026-12-23T12:00:00Z', payload: { message: 'compact summary' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { model_context_window: 200000, last_token_usage: { total_tokens: 10000 } } } }),
  ].join('\n') + '\n', 'utf8');
  const x3 = readCodexRolloutXray(file);
  assert.equal(x3.totalTokens, 10000);
  assert.equal(x3.fillPercent, 5);
  assert.equal(x3.lastCompactAt, '2026-12-23T12:00:00Z');

  // Truncate & rewrite detection
  await fs.writeFile(file, `${JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { model_context_window: 100000, last_token_usage: { total_tokens: 75000 } } } })}\n`, 'utf8');
  const x4 = readCodexRolloutXray(file);
  assert.equal(x4.totalTokens, 75000);
  assert.equal(x4.fillPercent, 75);

  const live = collectLiveContextXray({ codexHome: tmp, maxSessions: 2 });
  assert.equal(live.sessions.length, 1);
  assert.equal(live.active.fillPercent, 75);
  assert.deepEqual(collectLiveContextXray({ codexHome: path.join(tmp, 'missing') }), { active: null, sessions: [] });

  const usage = {
    contextXray: live,
    multiAccountPool: { accounts: [], byProvider: {}, totals: { today: 0 }, poolSummary: {} },
    totals: { today: { totalTokens: 0, cacheHitPercent: 0 } },
    waveTelemetry: { waves: [], summary: {} },
  };
  const panelHtml = renderFleetEconomicsPanel(usage, { fleetTab: 'tokens' });
  const heroHtml = renderFleetHeroCard(usage, {});
  assert.ok(panelHtml.includes('data-context-xray="live"') && panelHtml.includes('75%'));
  assert.ok(heroHtml.includes('Контекст: <b>75%</b>'));
});

test('T-514-6: DeepSeek review guards — ReDoS immunity, EN declined extensions, linear prefix window', () => {
  // 1. Adversarial MEASURE_RE input must finish well under 50ms
  const t0 = performance.now();
  rescueUncoveredProhibitions(`${'1,'.repeat(25000)}x`, 'summary');
  assert.ok(performance.now() - t0 < 150, 'MEASURE_RE took too long on adversarial input');

  // 2. Adversarial automatic repeated line must finish well under 150ms
  const t1 = performance.now();
  extractLiteralClaims('automatic '.repeat(12000), { evidence: true });
  assert.ok(performance.now() - t1 < 150, 'extractLiteralClaims prefix scan took too long');

  // 3. Adversarial FILE_PATH_RE-style input must finish well under 150ms
  const t2 = performance.now();
  const res = computeIdfBacklinks(
    [{ id: 'a', body: 'a/'.repeat(30000) }, { id: 'b', body: 'scripts/df.ps1' }],
    { id: 'a', body: 'a/'.repeat(30000) },
  );
  assert.equal(res.length, 0);
  assert.ok(performance.now() - t2 < 150, 'FILE_PATH scanner took too long on adversarial input');

  // 4. English declined extension must NOT validate rejected duration as positive
  const guard = createClaimGuard('Current TTL is 7 days; we proposed extending to 14 days but rejected it.');
  assert.deepEqual(guard('TTL is 7 days.'), []);
  assert.deepEqual(guard('TTL is 14 days.'), ['duration']);

  const guardInline = createClaimGuard('Current TTL is 7 days, proposed extending to 14 days, declined.');
  assert.deepEqual(guardInline('TTL is 14 days.'), ['duration']);
});

test('T-514-7: DeepSeek review guards — polarity dominance, KV topical gate, contentById fallback, indexed scan & totals', () => {
  // 1. Polarity dominance ("запрещено использовать", "must be disabled", "do not enable")
  const polPairs = [
    { id: 'ru-allow', status: 'accepted', title: 'Разрешено использовать прямой push в main', entities: [], relations: [] },
    { id: 'ru-deny', status: 'accepted', title: 'Запрещено использовать прямой push в main', entities: [], relations: [] },
  ];
  assert.equal(detectKbContradictions(polPairs, polPairs[0])[0]?.type, 'polarity_conflict');

  const enMust = [
    { id: 'en-on', status: 'accepted', title: 'Telemetry feature must be enabled', entities: [], relations: [] },
    { id: 'en-off', status: 'accepted', title: 'Telemetry feature must be disabled', entities: [], relations: [] },
  ];
  assert.equal(detectKbContradictions(enMust, enMust[0])[0]?.type, 'polarity_conflict');

  const enDoNot = [
    { id: 'en-do', status: 'accepted', title: 'Enable auto sync on startup', entities: [], relations: [] },
    { id: 'en-dont', status: 'accepted', title: 'Do not enable auto sync on startup', entities: [], relations: [] },
  ];
  assert.equal(detectKbContradictions(enDoNot, enDoNot[0])[0]?.type, 'polarity_conflict');

  // 2. Unrelated records with generic KV keys must NOT false-positive
  const unrelated = [
    { id: 'u1', status: 'accepted', title: 'Backup retention guide', body: 'timeout = 30\nowner: Alice', entities: [], relations: [] },
    { id: 'u2', status: 'accepted', title: 'Telemetry export format', body: 'timeout = 60\nowner: Bob', entities: [], relations: [] },
  ];
  assert.equal(scanCatalogContradictions(unrelated).count, 0);

  // 3. Related records with conflicting KV keys DO flag
  const related = [
    { id: 'r1', status: 'accepted', title: 'HTTP client retry tuning', body: 'timeout = 30', entities: [], relations: [] },
    { id: 'r2', status: 'accepted', title: 'HTTP client retry policy', body: 'timeout = 60', entities: [], relations: [] },
  ];
  assert.equal(scanCatalogContradictions(related).count, 1);

  // 4. Partial contentById Map must fall back to r.body for other records
  const bl = computeIdfBacklinks(
    [
      { id: 'target', entities: [], relations: [] },
      { id: 'other', entities: [], relations: [], body: 'See scripts/df.ps1' },
    ],
    { id: 'target', entities: [], relations: [], body: 'Uses scripts/df.ps1' },
    { contentById: new Map([['target', 'Uses scripts/df.ps1']]) },
  );
  assert.equal(bl.length, 1);
  assert.deepEqual(bl[0].sharedFiles, ['scripts/df.ps1']);

  // 5. Capped scan returns accurate total + truncated metadata
  const many = Array.from({ length: 6 }, (_, i) => ({
    id: `dup-${i}`,
    status: 'accepted',
    title: 'Единая политика кэша артефактов',
    entities: [],
    relations: [],
  }));
  const capped = scanCatalogContradictions(many, { maxPairs: 2 });
  assert.equal(capped.count, 2);
  assert.equal(capped.total, 15);
  assert.equal(capped.truncated, true);

  // 6. Indexed scan stays fast on 1000 clean records
  const big = Array.from({ length: 1000 }, (_, i) => ({
    id: `rec-${i}`,
    status: 'accepted',
    title: `topic${String(i).padStart(5, '0')} alpha beta gamma delta`,
    body: 'ok',
    entities: [],
    relations: [],
  }));
  const t0 = performance.now();
  const bigRes = scanCatalogContradictions(big, { maxPairs: 8 });
  assert.equal(bigRes.count, 0);
  assert.ok(performance.now() - t0 < 500, `Indexed scan took ${Math.round(performance.now() - t0)}ms`);
});

test('T-514-8: Hamilton allocation keeps zero-weight media at 0 and UI shows truncated count + clickable conflict', () => {
  const r = reconcileContextBreakdown({ baseTokens: 1, chatTokens: 1, toolTokens: 1, mediaTokens: 0 }, 1, 100);
  assert.equal(r.categories.media, 0);
  assert.equal(r.categories.base + r.categories.chat + r.categories.tools + r.categories.media, 1);

  const html = renderLocalKbSecondBrainPanel(
    {
      graph: { coveragePct: 100, orphanCount: 0, entitiesCount: 1, relationsCount: 0 },
      freshness: { total: 1, freshCount: 1, staleCount: 0 },
      contradictions: { count: 8, total: 15, truncated: true, pairs: [] },
      records: [{ id: 'a', kind: 'decision', title: 'A', status: 'accepted', freshnessStatus: 'fresh', entities: [], relations: [] }],
    },
    {
      kbLocalReader: {
        record: { id: 'a', kind: 'decision', title: 'A', path: 'knowledge/records/a.md', entities: [], relations: [] },
        content: 'hello',
        backlinks: [],
        contradictions: [{ id: 'b', reason: 'test conflict' }],
        contradictionsTotal: 12,
        contradictionsTruncated: true,
      },
    },
  );
  assert.ok(html.includes('Конфликтов: 15+'));
  assert.ok(html.includes('Возможные противоречия (12+):'));
  assert.ok(html.includes('data-action="kb-local-read" data-record-id="b"'));
});

test('T-522 CDX-012: claim-grounding scans past char 4096 via overlapping sliding windows', () => {
  const padding = 'абвг '.repeat(1050); // > 5200 chars, no sentence breaks
  const longSource = `${padding}никогда не удалять резервные копии и таймаут 14 дней`;
  const claims = extractLiteralClaims(longSource);
  assert.ok(claims.has('duration:day:14'), `Expected duration:day:14 past char 4096, got ${[...claims]}`);
  const rescued = rescueUncoveredProhibitions(longSource, 'Всё готово');
  assert.ok(rescued.some((r) => r.kind === 'prohibition' || r.text.includes('никогда не удалять')), 'Expected prohibition rescue past char 4096');
});

test('T-529 M4: collectFleetContextXray returns all 8 adapters with honest availability and null metrics', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-t529-fleet-xray-'));
  t.after(() => {
    clearContextXrayCache();
    return fs.rm(tmp, { recursive: true, force: true });
  });
  const res = collectFleetContextXray({ homeDir: tmp, codexHome: path.join(tmp, 'missing-codex') });
  assert.equal(res.schema, 'fleet-context-xray/v2');
  assert.equal(res.summary.totalTools, 8);
  assert.equal(res.adapters.length, FLEET_XRAY_ADAPTERS.length);
  const tools = new Set(res.adapters.map((a) => a.tool));
  for (const name of ['codex', 'antigravity', 'kimi', 'deepseek', 'qoder', 'mimo', 'zcode', 'workbuddy']) {
    assert.ok(tools.has(name), `missing adapter for ${name}`);
  }
  for (const a of res.adapters) {
    assert.ok(['ok', 'needs-export', 'api-only'].includes(a.availability));
    if (a.availability !== 'ok') {
      assert.equal(a.totalTokens, null, `${a.tool} must report null totalTokens when unavailable`);
      assert.equal(a.fillPercent, null, `${a.tool} must report null fillPercent when unavailable`);
    }
  }
});

test('T-530: Fleet Context X-Ray v2 strip and honest Auto-Calibrate panel pass dom-contract XSS & ARIA checks', () => {
  const fleet = collectFleetContextXray({ homeDir: path.join(os.tmpdir(), '__missing__'), codexHome: path.join(os.tmpdir(), '__missing__') });
  const usage = {
    fleetContextXray: fleet,
    multiAccountPool: { accounts: [], byProvider: {}, totals: { today: 0 }, poolSummary: {} },
    totals: { today: { totalTokens: 0, cacheHitPercent: 0 } },
    waveTelemetry: { waves: [], summary: {} },
    autoCalibrate: {
      available: true,
      stages: { ACTIVE: 0, CANDIDATE: 9, QUARANTINE: 2, DEPRECATED: 0 },
      totalInstincts: 11,
      totalHits: 11,
      totalPrevented: 0,
      preventionRatePct: 0,
      preventionRateDefined: false,
      episodesCount: 3,
      pendingCount: 1,
      storageMode: 'primary:readonly',
      topInstincts: [],
    },
  };
  const fleetHtml = renderFleetEconomicsPanel(usage, { fleetTab: 'tokens' });
  assert.ok(fleetHtml.includes('data-fleet-context-xray="v2"'));
  assert.ok(fleetHtml.includes('needs-export') && fleetHtml.includes('api-only'));
  assert.equal(assertNoRawScriptOrHandler(fleetHtml).ok, true);
  assert.equal(assertAriaValid(fleetHtml).ok, true);

  const acHtml = renderAutoCalibratePanel(usage);
  assert.ok(acHtml.includes('н/д (Shadow)'));
  assert.ok(acHtml.includes('Эпизоды: 3'));
  assert.ok(acHtml.includes('Pending: 1'));
  assert.equal(assertNoRawScriptOrHandler(acHtml).ok, true);
  assert.equal(assertAriaValid(acHtml).ok, true);
});

test('T-615 IMM-08: crossmem-intelligence invokes app_kb_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createKnowledgeBaseModule()]);
  const res = await reg.invokeTool('app_kb_action', { action: 'contradiction_check' }, { roots: { v2Root: os.tmpdir(), kbRoot: '' } });
  assert.equal(res.ok, true);
  await assert.rejects(
    () => reg.invokeTool('app_kb_action', { action: 'contradiction_check', __bogusKey: 1 }, { roots: { v2Root: os.tmpdir(), kbRoot: '' } }),
    /INVALID_TOOL_ARGS/,
  );
});
