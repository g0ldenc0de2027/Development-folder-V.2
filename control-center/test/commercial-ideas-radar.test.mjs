import { ControlConfigStore } from '../src/core/config-store.mjs';
import { ModuleRegistry } from '../src/modules/registry.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildProjectHandoffFromIdea,
  evaluateCommercialVerdict,
  normalizeRadarThresholds,
  sanitizeIdeaSlug,
} from '../src/core/commercial-ideas-logic.mjs';
import { CommercialIdeasStore, openCommercialIdeasStore } from '../src/core/commercial-ideas-store.mjs';
import {
  addIdeaToRadarWatchlist,
  evaluateIdeaWithRadar,
  getRadarBridgeStatus,
  parseRadarCliPayload,
  resolveRadarScoutRoot,
} from '../src/core/radar-scout-bridge.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createTodoPlannerModule } from '../src/modules/todo-planner.mjs';
import { buildCommandPaletteItems } from '../src/ui/command-palette.mjs';
import { handleCommercialIdeaAction, renderCommercialIdeasPanel } from '../src/ui/views/commercial-ideas-panel.mjs';
import { renderTodoViewHtml } from '../src/ui/views/todo-view.mjs';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t539-ci-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('pure L1a: thresholds, slug transliteration, honest GO/WATCH/NO_GO verdicts, and project handoff', () => {
  const th = normalizeRadarThresholds({ market: 'ru', goMinScore: 75, watchMinScore: 99, minWtpStage: 'W2', maxRiskScore: 55, maxMvpWeeks: 6 });
  assert.equal(th.market, 'ru');
  assert.equal(th.goMinScore, 75);
  assert.equal(th.watchMinScore, 70);

  assert.equal(sanitizeIdeaSlug('Аудит договоров SaaS!'), 'audit-dogovorov-saas');
  assert.equal(sanitizeIdeaSlug('!'), 'new-product');
  // P2 #7: trailing hyphen after 40-char slice must be stripped
  const sliced = sanitizeIdeaSlug('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbb');
  assert.equal(sliced.endsWith('-'), false);

  const go = evaluateCommercialVerdict({
    radarResult: { score: 78, scoreSource: 'explicit', wtpStage: 'W3', competitorCount: 4, riskScore: 30, evidenceCount: 5 },
    thresholds: th,
    idea: { estimatedMvpWeeks: 4 },
  });
  assert.equal(go.verdict, 'GO');
  assert.equal(go.recommendedAction, 'create_project');

  // P2 #8: riskScore: null must fall back to 50 (not 0)
  const nullRisk = evaluateCommercialVerdict({
    radarResult: { score: 80, scoreSource: 'explicit', wtpStage: 'W3', competitorCount: 2, riskScore: null, evidenceCount: 3 },
    thresholds: th,
    idea: { estimatedMvpWeeks: 4 },
  });
  assert.equal(nullRisk.riskScore, 50);

  // P1 #4: derived-only score must be capped at WATCH (cannot fabricate GO)
  const derivedOnly = evaluateCommercialVerdict({
    radarResult: { score: 85, scoreSource: 'derived', wtpStage: 'W3', competitorCount: 3, riskScore: 20, evidenceCount: 3 },
    thresholds: th,
    idea: { estimatedMvpWeeks: 2 },
  });
  assert.equal(derivedOnly.verdict, 'WATCH');
  assert.equal(derivedOnly.recommendedAction, 'watchlist');

  const capped = evaluateCommercialVerdict({
    radarResult: { score: 90, scoreSource: 'explicit', wtpStage: 'W3', competitorCount: 0, riskScore: 20, evidenceCount: 0 },
    thresholds: th,
    idea: { estimatedMvpWeeks: 2 },
  });
  assert.equal(capped.verdict, 'WATCH');
  assert.equal(capped.recommendedAction, 'watchlist');

  const noGo = evaluateCommercialVerdict({
    radarResult: { score: 25, scoreSource: 'explicit', wtpStage: 'W0', competitorCount: 1, riskScore: 85, evidenceCount: 2 },
    thresholds: th,
    idea: { estimatedMvpWeeks: 14 },
  });
  assert.equal(noGo.verdict, 'NO_GO');
  assert.equal(noGo.recommendedAction, 'archive');

  const handoff = buildProjectHandoffFromIdea({
    id: 'IDEA-0001',
    title: 'ИИ Юрист SMB',
    hypothesis: 'Ускоряет проверку договоров',
    verdict: 'GO',
    score: 82,
    riskScore: 40,
    miniTzMarkdown: 'REQ-001: Upload PDF',
  });
  assert.equal(handoff.suggestedName, 'ii-yurist-smb');
  assert.equal(handoff.tier, 'C2');
  assert.ok(handoff.brief.includes('REQ-001: Upload PDF'));
});

test('SQLite store CRUD, monotonic IDs, required dataDir, and clean close', async () => {
  // P1 #6: refuse silent process.cwd() fallback
  assert.throws(() => openCommercialIdeasStore({}), /IDEAS_DATA_DIR_REQUIRED/);

  await withTempDir(async (tmp) => {
    const store = new CommercialIdeasStore(path.join(tmp, 'ideas.sqlite'));
    try {
      const created = store.createIdea({ title: 'B2B Invoice Bot', hypothesis: 'Save accounting hours', market: 'ru_intl', estimatedMvpWeeks: 3 });
      assert.equal(created.id, 'IDEA-0001');
      assert.equal(created.stage, 'draft');

      store.updateIdea(created.id, { monetizationModel: '2990 RUB/mo' });
      const evaluated = store.recordRadarEvaluation(created.id, {
        verdict: 'GO',
        score: 84,
        wtpStage: 'W3',
        competitorCount: 3,
        riskScore: 35,
        radarMode: 'headless_cli',
        miniTzMarkdown: '## Mini-TZ',
      });
      assert.equal(evaluated.stage, 'verdict_ready');
      assert.equal(evaluated.verdict, 'GO');

      const moved = store.transitionStage(created.id, { stage: 'in_development' });
      assert.equal(moved.stage, 'in_development');
      const stats = store.getStats();
      assert.equal(stats.total, 1);
      assert.equal(stats.go, 1);
      assert.equal(stats.inDevelopment, 1);

      // P2 #9: deleting the newest idea must not reuse its ID
      assert.equal(store.deleteIdea(created.id), true);
      const second = store.createIdea({ title: 'Second Idea' });
      assert.equal(second.id, 'IDEA-0002');
    } finally {
      store.close();
    }
  });
});

test('hybrid Radar bridge enforces honest parsing, timeouts, token parity, UNC & symlink guards', async () => {
  // P0 #1: reject UNC paths unconditionally
  assert.equal(resolveRadarScoutRoot({ radarScoutPath: '\\\\evil\\share\\radar' }).errorCode, 'RADAR_UNC_BLOCKED');

  await withTempDir(async (tmp) => {
    const fakeRadar = path.join(tmp, '4. OSINT and DEEP RESEARCH PARSER');
    await fs.mkdir(path.join(fakeRadar, 'src'), { recursive: true });
    await fs.writeFile(path.join(fakeRadar, 'src', 'cli.mjs'), '// mock\n');

    // Nest empty-dev one level deeper so fakeRadar is not discovered as its sibling
    const isolatedDev = path.join(tmp, 'nested', 'empty-dev');
    const unavail = await evaluateIdeaWithRadar({
      idea: { title: 'Test Idea' },
      radarSettings: { radarScoutPath: path.join(tmp, 'missing-radar'), radarPort: 4799 },
      roots: { devFolderRoot: isolatedDev },
      httpFetch: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.equal(unavail.ok, false);
    assert.equal(unavail.recoverable, true);
    assert.equal(unavail.code, 'RADAR_SCOUT_UNAVAILABLE');

    // P1 #2: status honors token presence (running without token reports headless_cli + liveApiNeedsToken)
    const noTokStatus = await getRadarBridgeStatus({
      radarSettings: { radarScoutPath: fakeRadar, radarPort: 4799 },
      roots: {},
      httpFetch: async () => ({ ok: true, json: async () => ({ ok: true, version: '2.6.1' }) }),
    });
    assert.equal(noTokStatus.mode, 'headless_cli');
    assert.equal(noTokStatus.ok, true);
    assert.equal(noTokStatus.available, true);
    assert.equal(noTokStatus.liveApiNeedsToken, true);

    const unavailStatus = await getRadarBridgeStatus({
      radarSettings: { radarScoutPath: path.join(tmp, 'missing-radar'), radarPort: 4799 },
      roots: { devFolderRoot: isolatedDev },
      httpFetch: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.equal(unavailStatus.mode, 'unavailable');
    assert.equal(unavailStatus.ok, false);
    assert.equal(unavailStatus.available, false);

    // Live API happy path
    const live = await evaluateIdeaWithRadar({
      idea: { title: 'Contract AI', targetAudience: 'SMB', estimatedMvpWeeks: 4 },
      radarSettings: { radarScoutPath: fakeRadar, radarPort: 4799, sessionToken: 'tok-123' },
      roots: {},
      httpFetch: async (url, opts) => {
        assert.equal(opts.redirect, 'manual');
        if (url.endsWith('/api/health')) return { ok: true, json: async () => ({ ok: true, version: '2.6.1' }) };
        if (url.includes('/api/search')) return { ok: true, json: async () => ({ cards: [{ id: 'c1', score: 80, wtpStage: 'W3', riskScore: 30 }], competitorMatrix: [{}, {}] }) };
        return { ok: true, json: async () => ({ markdown: '# Mini-TZ generated' }) };
      },
    });
    assert.equal(live.ok, true);
    assert.equal(live.radarMode, 'live_api');
    assert.equal(live.verdict, 'GO');
    assert.ok(live.miniTzMarkdown.includes('Mini-TZ generated'));

    // P1 #3: HTTP /api/search failure surfaces RADAR_API_ERROR honestly instead of silently hiding it
    const apiErr = await evaluateIdeaWithRadar({
      idea: { title: 'Contract AI', estimatedMvpWeeks: 4 },
      radarSettings: { radarScoutPath: fakeRadar, radarPort: 4799, sessionToken: 'bad-tok' },
      roots: {},
      httpFetch: async (url) => {
        if (url.endsWith('/api/health')) return { ok: true, json: async () => ({ ok: true }) };
        return { ok: false, status: 401 };
      },
    });
    assert.equal(apiErr.ok, false);
    assert.equal(apiErr.code, 'RADAR_API_ERROR');
    assert.equal(apiErr.status, 401);

    // Headless CLI fallback when /api/health is down
    const fallback = await evaluateIdeaWithRadar({
      idea: { title: 'Contract AI', estimatedMvpWeeks: 4 },
      radarSettings: { radarScoutPath: fakeRadar, radarPort: 4799 },
      roots: {},
      httpFetch: async () => { throw new Error('ECONNREFUSED'); },
      cliRunner: async () => ({
        ok: true,
        stdout: JSON.stringify({ score: 56, wtpStage: 'W2', riskScore: 40, cards: [{ id: 'k1' }], competitorMatrix: [{}] }),
      }),
    });
    assert.equal(fallback.ok, true);
    assert.equal(fallback.radarMode, 'headless_cli');
    assert.equal(fallback.verdict, 'WATCH');

    // P1 #4: non-JSON CLI stdout yields parseError & zero evidence (never fabricated WATCH)
    const badCli = await evaluateIdeaWithRadar({
      idea: { title: 'Broken CLI' },
      radarSettings: { radarScoutPath: fakeRadar, radarPort: 4799 },
      roots: {},
      httpFetch: async () => { throw new Error('ECONNREFUSED'); },
      cliRunner: async () => ({ ok: true, stdout: 'INFO: something went wrong and emitted a long non-JSON diagnostic message '.repeat(3) }),
    });
    assert.equal(badCli.ok, false);
    assert.equal(badCli.code, 'RADAR_PARSE_ERROR');

    // P1 #4: unscored JSON cards set scoreSource='derived' -> capped at WATCH
    const unscored = await evaluateIdeaWithRadar({
      idea: { title: 'Unscored Cards' },
      radarSettings: { radarScoutPath: fakeRadar, radarPort: 4799 },
      roots: {},
      httpFetch: async () => { throw new Error('ECONNREFUSED'); },
      cliRunner: async () => ({ ok: true, stdout: JSON.stringify({ cards: [{}, {}, {}] }) }),
    });
    assert.equal(unscored.ok, true);
    assert.equal(unscored.verdict, 'WATCH');

    // P2 #13: JSON containing Cookie: header is parsed BEFORE secret redaction
    const cookieParsed = parseRadarCliPayload('INFO\n{"cards":[{"id":"x","summary":"Cookie: secret=123"}],"score":72,"wtpStage":"W2"}');
    assert.equal(cookieParsed.parseError, false);
    assert.equal(cookieParsed.score, 72);
    assert.equal(cookieParsed.scoreSource, 'explicit');
    assert.equal(cookieParsed.radarCardId, 'x');
    assert.equal(cookieParsed.cards[0].summary.includes('secret=123'), false);

    // P1 #5: watchlist extracts real ID from noisy prefix and rejects missing ID honestly
    const wlOk = await addIdeaToRadarWatchlist({
      idea: { id: 'IDEA-0009', title: 'Monitor' },
      radarSettings: { radarScoutPath: fakeRadar },
      cliRunner: async () => ({ ok: true, stdout: 'LOG starting...\n{"watchlist":{"id":"wl-real-9"}}' }),
    });
    assert.equal(wlOk.ok, true);
    assert.equal(wlOk.watchlistId, 'wl-real-9');

    const wlBad = await addIdeaToRadarWatchlist({
      idea: { id: 'IDEA-0009', title: 'Monitor' },
      radarSettings: { radarScoutPath: fakeRadar },
      cliRunner: async () => ({ ok: true, stdout: 'no json here' }),
    });
    assert.equal(wlBad.ok, false);
    assert.equal(wlBad.code, 'RADAR_WATCHLIST_FAILED');

    const linkRadar = path.join(tmp, 'link-radar');
    let linked = false;
    try {
      fsSync.symlinkSync(fakeRadar, linkRadar, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(err?.code)) throw err;
    }
    if (linked) {
      assert.equal(resolveRadarScoutRoot({ radarScoutPath: linkRadar }).errorCode, 'RADAR_SYMLINK_BLOCKED');
    }
  });
});

test('todo-planner app_commercial_idea_action enforces auth and runs full funnel E2E', async () => {
  assert.equal(resolveToolAuthClass('app_commercial_idea_action', { action: 'list' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass('app_commercial_idea_action', { action: 'create_idea' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_commercial_idea_action', { action: 'save_thresholds', goMinScore: 72 }).authClass, 'authenticated-write');
  // P0 #1: changing radarScoutPath requires confirmed-write
  assert.equal(resolveToolAuthClass('app_commercial_idea_action', { action: 'save_thresholds', radarScoutPath: 'C:\\radar' }).authClass, 'confirmed-write');
  assert.equal(resolveToolAuthClass('app_commercial_idea_action', { action: 'evaluate_idea' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_commercial_idea_action', { action: 'launch_project_draft' }).authClass, 'confirmed-write');
  assert.equal(resolveToolAuthClass('app_commercial_idea_action', { action: 'unknown_future_action' }).authClass, 'authenticated-write');

  await withTempDir(async (tmp) => {
    const fakeRadar = path.join(tmp, 'radar');
    await fs.mkdir(path.join(fakeRadar, 'src'), { recursive: true });
    await fs.writeFile(path.join(fakeRadar, 'src', 'cli.mjs'), '// mock\n');

    const cfg = { radarIdeaSettings: { radarScoutPath: fakeRadar, radarPort: 4799, thresholds: normalizeRadarThresholds({}) } };
    const mod = createTodoPlannerModule({
      radarHttpFetch: async () => { throw new Error('offline'); },
      radarCliRunner: async (_root, args) => {
        if (args[0] === 'watchlist') return { ok: true, stdout: '{"id":"wl-42"}' };
        return { ok: true, stdout: JSON.stringify({ score: 80, wtpStage: 'W3', riskScore: 25, cards: [{ id: 'opp-1' }], competitorMatrix: [{}, {}] }) };
      },
    });
    const ciTool = mod.tools.find((t) => t.name === 'app_commercial_idea_action');
    assert.ok(ciTool);
    const ctx = {
      roots: { dataDir: tmp, pluginRoot: tmp, devFolderRoot: tmp },
      store: {
        todoDbPath: path.join(tmp, 'todo.sqlite'),
        async readControlConfig() { return cfg; },
        async mutateControlConfig(fn) { fn(cfg); return cfg; },
        async appendOperatorAudit() { return true; },
      },
    };

    const savedTh = await ciTool.handler({ action: 'save_thresholds', goMinScore: 72, market: 'ru' }, ctx);
    assert.equal(savedTh.ok, true);
    assert.equal(savedTh.thresholds.goMinScore, 72);

    const created = await ciTool.handler({ action: 'create_idea', title: 'Automated Tender Scout', market: 'ru', estimatedMvpWeeks: 4 }, ctx);
    assert.equal(created.ok, true);

    const updated = await ciTool.handler({ action: 'update_idea', id: created.item.id, monetizationModel: '3990 RUB/mo' }, ctx);
    assert.equal(updated.ok, true);
    assert.equal(updated.item.monetizationModel, '3990 RUB/mo');

    const missing = await ciTool.handler({ action: 'update_idea', id: 'IDEA-9999', title: 'Nope' }, ctx);
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'IDEA_NOT_FOUND');

    const handoffPrep = await ciTool.handler({ action: 'prepare_project_handoff', id: created.item.id }, ctx);
    assert.equal(handoffPrep.ok, true);
    assert.equal(handoffPrep.handoff.suggestedName, 'automated-tender-scout');

    const evaluated = await ciTool.handler({ action: 'evaluate_idea', id: created.item.id }, ctx);
    assert.equal(evaluated.item.verdict, 'GO');
    assert.equal(evaluated.item.radarMode, 'headless_cli');

    const wl = await ciTool.handler({ action: 'send_to_watchlist', id: created.item.id }, ctx);
    assert.equal(wl.item.stage, 'watchlist');
    assert.equal(wl.watchlistId, 'wl-42');

    const launched = await ciTool.handler({ action: 'launch_project_draft', id: created.item.id }, ctx);
    assert.equal(launched.item.stage, 'in_development');
    assert.equal(launched.handoff.suggestedName, 'automated-tender-scout');

    const archived = await ciTool.handler({ action: 'archive_idea', id: created.item.id, refusalReason: 'Duplicate' }, ctx);
    assert.equal(archived.item.stage, 'archived');
    assert.equal(archived.item.refusalReason, 'Duplicate');

    const deleted = await ciTool.handler({ action: 'delete_idea', id: created.item.id }, ctx);
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);

    const noCfg = await ciTool.handler({ action: 'save_thresholds', goMinScore: 68 }, { ...ctx, store: {} });
    assert.equal(noCfg.ok, false);
    assert.equal(noCfg.code, 'CONFIG_STORE_UNAVAILABLE');
  });
});

test('CommercialIdeasPanel escapes XSS, handles error toasts & busy guard, and integrates cleanly in todo-view', async () => {
  const dash = {
    summaries: {
      'todo-planner': {
        counts: { my_day: 0, inbox: 0, important: 0, planned: 0, overdue: 0, all: 0, completed: 0, byList: {} },
        lists: [],
        tasks: [],
        tags: [],
        commercialIdeas: {
          stats: { total: 1, go: 1, watch: 0, inDevelopment: 0 },
          thresholds: normalizeRadarThresholds({}),
          items: [{
            id: 'IDEA-0001',
            title: 'XSS <script>alert(1)</script>',
            hypothesis: '<img src=x onerror=alert(1)>',
            targetAudience: 'SMB',
            monetizationModel: 'SaaS',
            market: 'ru_intl',
            estimatedMvpWeeks: 4,
            stage: 'verdict_ready',
            verdict: 'GO',
            score: 82,
            wtpStage: 'W3',
            competitorCount: 2,
            riskScore: 30,
            radarMode: 'headless_cli',
            radarSummary: { reasons: ['Strong WTP'] },
            miniTzMarkdown: 'REQ-001',
          }],
        },
      },
    },
  };
  const html = renderCommercialIdeasPanel(dash, { commIdeas: { selectedId: 'IDEA-0001' } });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('style='), false);
  assert.equal(html.includes('data-commercial-ideas="v1"'), true);

  // todo-view must omit drop target on commercial_ideas
  const todoHtml = renderTodoViewHtml({ dashboard: dash, todo: { smartList: 'commercial_ideas' } });
  assert.equal(todoHtml.includes('data-drop-smart="commercial_ideas"'), false);
  assert.equal(todoHtml.includes('data-commercial-ideas="v1"'), true);

  // error toast on ci-check-radar failure and busy guard on ci-evaluate
  const toasts = [];
  let calls = 0;
  const st = { commIdeas: { busy: true } };
  await handleCommercialIdeaAction('ci-evaluate', { dataset: { id: 'IDEA-0001' } }, {
    state: st,
    transport: { async callTool() { calls += 1; return { ok: true }; } },
    addToast: (m, t) => toasts.push([m, t]),
  });
  assert.equal(calls, 0);

  await handleCommercialIdeaAction('ci-check-radar', { dataset: {} }, {
    state: { commIdeas: {} },
    transport: { async callTool() { return { ok: false, guidance: 'Radar down' }; } },
    addToast: (m, t) => toasts.push([m, t]),
  });
  assert.deepEqual(toasts[0], ['Radar down', 'err']);

  const cmd = buildCommandPaletteItems({ groups: [], modules: [], summaries: {} }, '');
  assert.equal(cmd.some((it) => it.id === 'act:commercial-ideas' && it.kind === 'open-commercial-ideas'), true);

  // T-544: edit form & delete confirm modal wiring
  const editHtml = renderCommercialIdeasPanel(dash, { commIdeas: { selectedId: 'IDEA-0001', openForm: 'edit' } });
  assert.equal(editHtml.includes('ci-submit-edit'), true);
  assert.equal(editHtml.includes('ci-delete'), true);
  assert.equal(editHtml.includes('style='), false);

  const stDel = { commIdeas: { selectedId: 'IDEA-0001', openForm: 'edit' } };
  let deletedPayload = null;
  await handleCommercialIdeaAction('ci-delete', { dataset: { id: 'IDEA-0001' } }, {
    state: stDel,
    transport: { async callTool(_t, args) { deletedPayload = args; return { ok: true, deleted: true }; } },
    refreshDashboard: async () => {},
    render: () => {},
    addToast: () => {},
  });
  assert.ok(stDel.confirmModal && typeof stDel.confirmModal.onConfirm === 'function');
  await stDel.confirmModal.onConfirm();
  assert.deepEqual(deletedPayload, { action: 'delete_idea', id: 'IDEA-0001' });
  assert.equal(stDel.commIdeas.selectedId, '');
});

test('Radar settings persist through registry writes and path changes require confirmation', async () => {
  await withTempDir(async (tmp) => {
    const roots = { dataDir: tmp, v2Root: tmp, pluginRoot: tmp, kbRoot: '' };
    const ctx = { roots, store: new ControlConfigStore({ roots }), sessionToken: 'test-session' };
    const registry = new ModuleRegistry([createTodoPlannerModule()]);
    const invoke = (args) => registry.invokeTool('app_commercial_idea_action', { _appToken: ctx.sessionToken, ...args }, ctx);
    const change = { action: 'save_thresholds', radarScoutPath: path.join(tmp, 'radar'), radarPort: 4899 };
    await assert.rejects(invoke(change), /CONFIRMATION_REQUIRED/);
    assert.equal((await ctx.store.readControlConfig()).radarIdeaSettings.radarScoutPath, '');
    assert.equal((await invoke({ ...change, confirmAction: true })).ok, true);
    await invoke({ action: 'save_thresholds', goMinScore: 72 });
    ctx.store = new ControlConfigStore({ roots });
    const saved = await invoke({ action: 'get_thresholds' });
    assert.equal(saved.thresholds.goMinScore, 72);
    assert.equal(saved.radarPort, 4899);
    assert.equal((await ctx.store.readControlConfig()).radarIdeaSettings.radarScoutPath, change.radarScoutPath);
  });
});
