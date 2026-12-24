import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildProjectEvidenceReadModel } from '../src/core/evidence-read-model.mjs';
import { OPERATOR_SCREENS, renderOperatorWorkbench } from '../src/ui/views/operator-desk-view.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const { assertAriaValid, assertNoRawScriptOrHandler } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'dom-contract.mjs')).href
);

test('T-420 (P08): buildProjectEvidenceReadModel tracks defined/linked/pass, STALE_SHA, conflicts, and G9/G10 separation', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ev-rm-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  await fs.mkdir(path.join(tmpDir, 'spec/acceptance'), { recursive: true });
  await fs.mkdir(path.join(tmpDir, 'plan'), { recursive: true });
  await fs.writeFile(path.join(tmpDir, 'spec/spec.md'), '# Spec\n### FR-001 Export\n### NFR-001 Speed\n', 'utf8');
  await fs.writeFile(path.join(tmpDir, 'spec/acceptance/fr-001.feature'), '@FR-001\nFeature: Exp\n  Scenario: S1\n    Given a\n    When b\n    Then c\n', 'utf8');

  const sha1 = '1'.repeat(40);
  const sha2 = '2'.repeat(40);
  await fs.writeFile(
    path.join(tmpDir, 'plan/traceability.csv'),
    `req_id,adr_id,task_id,ac_id,test_id,ev_id,ev_sha,ev_status,status\nFR-001,ADR-1,T-1,AC-001,tests/t1,EV-1,${sha1},PASS,done\nNFR-001,ADR-1,T-1,AC-002,tests/t2,EV-2,${sha1},NOT_RUN,done\n`,
    'utf8',
  );
  await fs.writeFile(
    path.join(tmpDir, 'project-viewer-v2-owner-decisions.json'),
    JSON.stringify({ events: [{ type: 'accepted', itemId: 'G10_UAT' }] }),
    'utf8',
  );

  // Case 1: G10 without G9 + NFR done without PASS evidence -> conflicts detected, customerAccepted false
  const rm1 = buildProjectEvidenceReadModel({
    projectId: 'demo',
    projectRoot: tmpDir,
    currentHeadSha: sha1,
    nowUtc: '2026-12-18T12:00:00Z',
  });
  assert.equal(rm1.counts.defined, 2);
  assert.equal(rm1.counts.linked, 1);
  assert.ok(rm1.globalConflicts.includes('G10_WITHOUT_G9'));
  const nfrRow = rm1.rows.find((r) => r.requirement === 'NFR-001');
  assert.ok(nfrRow.conflicts.includes('TRACE_DONE_WITHOUT_PASS_EVIDENCE'));
  assert.equal(rm1.gateStatus.customerAccepted, false);

  // Case 2: head SHA advances -> prior PASS becomes STALE
  const rm2 = buildProjectEvidenceReadModel({
    projectId: 'demo',
    projectRoot: tmpDir,
    currentHeadSha: sha2,
    nowUtc: '2026-12-18T12:01:00Z',
  });
  const frRow2 = rm2.rows.find((r) => r.requirement === 'FR-001');
  assert.equal(frRow2.execution, 'STALE');
  assert.equal(frRow2.staleReason, 'HEAD_SHA_CHANGED');
  assert.equal(rm2.counts.staleCount, 2);
});

test('T-420 (P09 / A18): renderOperatorWorkbench exposes 6 accessible tabs, preserves escaped draft, and forbids generic Approve All', () => {
  assert.deepEqual(OPERATOR_SCREENS.map((s) => s.id), ['today', 'task', 'decision', 'verify', 'skills-rules', 'live']);

  const dash = {
    version: '1.0.0-v3.27',
    alerts: [],
    summaries: {
      'queue-workbenches': { tickets: [{ id: 'T-1', title: 'Экспорт отчёта', status: 'NEEDS_OWNER', durationMinutes: null }] },
      'project-analytics': { projects: [{ id: 'p1', name: 'Demo', weightedProgress: { percent: 50, status: 'ON_TRACK' }, riskFlags: [] }] },
      'backup-handover': { lastDrillStatus: 'pass', lastRtoMs: 1200 },
    },
  };

  for (const scr of OPERATOR_SCREENS) {
    const html = renderOperatorWorkbench(dash, {
      operatorScreen: scr.id,
      operatorDraft: 'Черновик <script>alert(1)</script>',
      evidenceReadModel: {
        counts: { defined: 2, linked: 1, executedPass: 1, staleCount: 0, conflictCount: 0 },
        gateStatus: { g9Authorized: true, g10Accepted: false },
        rows: [{ requirement: 'FR-001', scenarioLinked: true, execution: 'PASS', decision: 'AWAITING_G9_G10', nextAction: 'Запросить G10' }],
      },
    });
    assert.ok(html.includes('role="tablist"'));
    assert.ok(html.includes(`id="op-tab-${scr.id}" aria-selected="true"`));
    assert.ok(html.includes('aria-live="polite"'));
    assert.ok(!html.includes('Одобрить всё'));
    if (scr.id === 'task') {
      assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      assert.ok(!html.includes('<script>alert(1)</script>'));
    }
    if (scr.id === 'decision') {
      assert.ok(html.includes('Согласовать срез ТЗ (G4)'));
      assert.ok(html.includes('Разрешить передачу пакета (G9)'));
    }
    if (scr.id === 'verify') {
      assert.ok(html.includes('G9 Выдача: Разрешена'));
      assert.ok(html.includes('G10 Заказчик: Ожидает приёмки'));
    }
    assert.equal(assertNoRawScriptOrHandler(html).ok, true, `XSS/script violation on screen ${scr.id}`);
    assert.equal(assertAriaValid(html).ok, true, `Dangling ARIA reference on screen ${scr.id}`);
  }
});

import { buildSkillsRules, readCatalogFrom } from '../scripts/skills-rules.mjs';
import { renderSkillsRules, handleSkillsRules, entries, taskContext, taskContextHtml } from '../src/ui/views/skills-rules.mjs';

const loadCatalogFile = readCatalogFrom(REPO_ROOT);
const catalogStorage = () => {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: i => [...data.keys()][i],
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
  };
};

test('T-472: published entries have unique IDs and only valid approved rule references', async () => {
  const catalog = await buildSkillsRules(loadCatalogFile);
  assert.deepEqual(catalog.rules.filter(r => r.draft).map(r => r.id), [9, 10, 11]);
  assert.equal(entries(catalog).length, 20 + catalog.skills.length);
  await assert.rejects(buildSkillsRules(async f => (await loadCatalogFile(f)) + (f.endsWith('.md') ? '!' : '')), /RULE_DRIFT/);
  for (const change of [skills => skills.push(skills[0]), skills => skills[0].rules.push(9), skills => skills[0].rules.push(999)]) {
    await assert.rejects(buildSkillsRules(async f => {
      const text = await loadCatalogFile(f);
      if (!f.endsWith('skills.json')) return text;
      const data = JSON.parse(text);
      change(data.skills);
      return JSON.stringify(data);
    }), /INVALID_SKILL_ENTRY/);
  }
});

test('T-472: edits survive switching, local reload and conflict without changing the published text', async () => {
  const catalog = await buildSkillsRules(loadCatalogFile);
  const before = JSON.stringify(catalog);
  const store = catalogStorage();
  const a = {}, b = {};
  for (const state of [a, b]) renderSkillsRules(state, catalog, store);
  const id = 'rule-1';
  a.srDrafts.set(id, '</textarea><script>bad()</script>');
  handleSkillsRules('sr-open', 'rule-2', a, catalog, store);
  handleSkillsRules('sr-open', id, a, catalog, store);
  assert.match(renderSkillsRules(a, catalog, store), /&lt;script&gt;/);
  handleSkillsRules('sr-save', id, a, catalog, store);
  b.srDrafts.set(id, 'Second edit');
  handleSkillsRules('sr-save', id, b, catalog, store);
  assert.match(b.srMessage, /Другая вкладка/);
  assert.equal(b.srDrafts.get(id), 'Second edit');
  const html = renderSkillsRules({ srSearch: 'bad()' }, catalog, store);
  assert.match(html, /&lt;script&gt;/);
  assert.ok(!html.includes('<script>'));
  assert.equal(JSON.stringify(catalog), before);
  assert.match(renderSkillsRules({ srSearch: 'absent-query-000' }, catalog, store), /Совпадений нет/);
});

test('T-472: create and reload both kinds, retain edits when storage fails', async () => {
  const catalog = await buildSkillsRules(loadCatalogFile);
  const store = catalogStorage();
  for (const type of ['skill', 'rule']) {
    const state = {};
    handleSkillsRules('sr-create', type, state, catalog, store);
    renderSkillsRules(state, catalog, store);
    state.srDrafts.set(state.srEntry, 'Example ' + type);
    handleSkillsRules('sr-save', state.srEntry, state, catalog, store);
    assert.ok(renderSkillsRules({}, catalog, store).includes('Example ' + type));
  }
  assert.equal(store.length, 2);
  const state = {};
  renderSkillsRules(state, catalog, store);
  const key = entries(catalog)[0].key;
  store.setItem = () => { throw new Error('quota'); };
  state.srDrafts.set(key, 'Keep me');
  handleSkillsRules('sr-save', key, state, catalog, store);
  assert.match(state.srMessage, /недоступно/);
  assert.equal(state.srDrafts.get(key), 'Keep me');
});

test('T-472: switches select saved versions, deletion requires confirmation and undo restores content', async () => {
  const catalog = await buildSkillsRules(loadCatalogFile);
  const store = catalogStorage();
  const state = { operatorDraft: 'My task' };
  const act = (name, key) => handleSkillsRules('sr-' + name, key, state, catalog, store);
  const enabled = () => taskContext({}, catalog, store).map(r => r.key);
  const skill = entries(catalog)[0].key;
  act('toggle', 'rule-9');
  assert.deepEqual(enabled(), []);
  act('toggle', 'rule-1');
  act('toggle', skill);
  assert.deepEqual(enabled(), [skill, 'rule-1']);
  assert.match(taskContextHtml(state, catalog, store), /My task/);
  act('toggle', 'rule-1');
  assert.deepEqual(enabled(), [skill]);
  state.srDrafts.set(skill, 'Edited skill');
  act('save', skill);
  assert.deepEqual(enabled(), []);
  act('toggle', skill);
  assert.match(taskContextHtml({}, catalog, store), /Edited skill/);
  act('confirm-delete', skill);
  assert.deepEqual(enabled(), [skill]);
  act('delete', skill);
  act('confirm-delete', skill);
  assert.deepEqual(enabled(), []);
  act('undo');
  assert.deepEqual(enabled(), [skill]);
  const updated = structuredClone(catalog);
  updated.skills[0].steps += ' Update';
  assert.deepEqual(taskContext({}, updated, store), []);
  act('create', 'rule');
  const key = state.srEntry;
  state.srDrafts.set(key, 'New rule');
  act('save', key);
  act('toggle', key);
  assert.ok(enabled().includes(key));
  act('delete', key);
  act('confirm-delete', key);
  assert.ok(!enabled().includes(key));
  assert.ok(!renderSkillsRules({}, catalog, store).includes('New rule'));
});

import { prepareOperatorTicket } from '../src/ui/views/skills-rules.mjs';
import { renderAppModals } from '../src/ui/views/app-modals.mjs';

test('T-472: ticket preview freezes selected instructions and does not enable execution', async () => {
  const catalog = await buildSkillsRules(loadCatalogFile);
  const store = catalogStorage();
  const state = { dashboard: { summaries: {} }, operatorDraft: '  ' };
  assert.equal(prepareOperatorTicket(state, catalog, store), null);
  state.operatorDraft = 'Example "title"\n</textarea><script>bad()</script>';
  handleSkillsRules('sr-toggle', 'rule-1', state, catalog, store);
  state.createAiTicketModal = prepareOperatorTicket(state, catalog, store);
  handleSkillsRules('sr-toggle', 'rule-1', state, catalog, store);
  assert.equal(prepareOperatorTicket(state, catalog, store).count, 0);
  const html = renderAppModals(state);
  assert.match(html, /id="nt-title" value="Example &quot;title&quot;"/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /· rule-1\]/);
  assert.doesNotMatch(html, /· rule-2\]|<script>|id="nt-run-now"[^>]*checked/);
  state.createAiTicketModal = true;
  assert.doesNotMatch(renderAppModals(state), /Example|· rule-1\]/);
});

test('T-520: SKILLS and RULES direct nav, Engineer tab exits operatorMode, single-line signal ribbon & zcode store', async () => {
  const { execFileSync } = await import('node:child_process');
  const ccRoot = path.resolve(import.meta.dirname, '..');
  const uiDir = path.join(ccRoot, 'src', 'ui');
  const css = await fs.readFile(path.join(uiDir, 'styles.css'), 'utf8');
  const appJs = await fs.readFile(path.join(uiDir, 'app.mjs'), 'utf8');
  const clickJs = await fs.readFile(path.join(uiDir, 'views', 'app-click-handler.mjs'), 'utf8');
  const cmdkJs = await fs.readFile(path.join(uiDir, 'command-palette.mjs'), 'utf8');
  const zcodePath = path.join(ccRoot, 'scripts', 'zcode-cli.mjs');
  const zcodeJs = await fs.readFile(zcodePath, 'utf8');

  // Sticky top chrome dynamic height + single-line ribbon
  assert.match(css, /--cc-top-chrome-h:\s*84px;/);
  assert.match(css, /\.cc-sidebar\s*\{[^}]*top:\s*var\(--cc-top-chrome-h\);[^}]*height:\s*calc\(100vh - var\(--cc-top-chrome-h\)\);/);
  assert.match(css, /\.cc-signal-ribbon\s*\{[^}]*flex-wrap:\s*nowrap;/);
  assert.match(css, /\.signal-strip\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto;/);

  // Direct SKILLS and RULES entry points + app.mjs LOC budget
  assert.match(appJs, /data-action="open-skills-rules"/);
  assert.match(appJs, /--cc-top-chrome-h/);
  assert.match(cmdkJs, /kind:\s*'open-skills-rules'/);
  const lineCount = appJs.replace(/\r?\n$/, '').split(/\r?\n/).length;
  assert.ok(lineCount <= 1500, `app.mjs exceeds 1500 LOC (${lineCount})`);

  // Clean mode transitions in click handler (closing stale drawers)
  assert.match(clickJs, /if \(action === 'switch-group'\)\s*\{[^}]*state\.operatorMode = false;/);
  assert.match(clickJs, /if \(action === 'switch-tab'\)\s*\{[^}]*state\.operatorMode = false;/);
  assert.match(clickJs, /if \(action === 'open-skills-rules'\)\s*\{[^}]*state\.signalsDrawerOpen = false;[^}]*state\.selectedTicketId = null;[^}]*state\.operatorMode = true;[^}]*state\.operatorScreen = 'skills-rules';/);
  assert.match(clickJs, /if \(kind === 'open-skills-rules'\)\s*\{[^}]*state\.signalsDrawerOpen = false;[^}]*state\.selectedTicketId = null;[^}]*state\.operatorMode = true;[^}]*state\.operatorScreen = 'skills-rules';/);

  // Upstreamed ZCode atomic credential store patch + syntax check
  assert.match(zcodeJs, /ensureCliCredentialStore\(env\)/);
  assert.match(zcodeJs, /flag:\s*'wx'/);
  assert.match(zcodeJs, /EEXIST/);
  assert.match(zcodeJs, /ZCODE_CREDENTIAL_SECRET_FILE/);
  execFileSync(process.execPath, ['--check', zcodePath]);
});
