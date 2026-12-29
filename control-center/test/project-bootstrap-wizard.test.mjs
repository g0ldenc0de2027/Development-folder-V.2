import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { lintFiles } from '../design-system/validate.mjs';
import { validateUiSpec } from '../design-system/uispec-validator.mjs';
import {
  CANONICAL_SLUG_RE,
  WIZARD_STEPS,
  buildWizardFileTreePreview,
  buildWizardInterview,
  evaluateWizardReadiness,
  generateWizardAcceptanceFeature,
  generateWizardAdrMarkdown,
  generateWizardSpecMarkdown,
  generateWizardStarterTasks,
  generateWizardUiSpec,
  recommendProjectStack,
  slugifyProjectName,
  validateProjectSlug,
} from '../src/core/project-wizard-logic.mjs';
import { lintSpecMarkdown } from '../src/core/spec-studio-engine.mjs';
import { BUILTIN_TOOL_AUTH_MANIFEST, resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createWorkspacePickerModule } from '../src/modules/workspace-picker.mjs';
import { renderCreateProjectView } from '../src/ui/views/create-project-view.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');

function createMockStore() {
  const cfg = { recentWorkspaces: [], projectRepos: {}, projectPlans: {} };
  const audits = [];
  return {
    getConfig: () => cfg,
    async mutateControlConfig(fn) {
      fn(cfg);
      return cfg;
    },
    async appendOperatorAudit(action, target, details) {
      audits.push({ action, target, details });
    },
    audits,
  };
}

test('T-584 pure logic: slugifyProjectName transliterates Cyrillic and validateProjectSlug enforces canonical slug', () => {
  assert.equal(WIZARD_STEPS.length, 6);
  assert.equal(slugifyProjectName('Комбайн VK Shops (DCF)'), 'kombayn-vk-shops-dcf');
  assert.equal(slugifyProjectName('Мой_Новый Проект!'), 'moy-novyy-proekt');
  assert.equal(slugifyProjectName('123 сервис'), 'p-123-servis');
  assert.equal(slugifyProjectName(''), 'app');
  assert.equal(CANONICAL_SLUG_RE.test(slugifyProjectName('Шопсы_ВК_2027')), true);

  assert.equal(validateProjectSlug('dcf-app').ok, true);
  assert.equal(validateProjectSlug('DCF_App').ok, false);
  assert.equal(validateProjectSlug('DCF_App').suggestedSlug, 'dcf-app');
  assert.equal(validateProjectSlug('x').ok, false);
});

test('T-584 pure logic: adaptive interview respects lite/standard/full and auto-detects brief signals', () => {
  const lite = buildWizardInterview({ brief: 'Telegram бот', productType: 'bot', wizardMode: 'lite' });
  assert.equal(lite.questions.length, 0);
  assert.ok(lite.assumptions.length >= 2);
  assert.equal(lite.completenessPct, 100);

  const std = buildWizardInterview({
    brief: 'Публичный веб-сервис с VK API и обработкой ПДн (152-ФЗ)',
    productType: 'webapp',
    wizardMode: 'standard',
    answers: { q_monetization: 'A: Без платежей в MVP' },
  });
  assert.equal(std.totalCount, 5);
  assert.equal(std.questions.find((q) => q.id === 'q_data_privacy')?.autoDetectedFromBrief, true);
  assert.equal(std.questions.find((q) => q.id === 'q_audience')?.autoDetectedFromBrief, true);
  assert.ok(std.answeredCount >= 3);

  const full = buildWizardInterview({ brief: '', productType: 'webapp', wizardMode: 'full' });
  assert.equal(full.totalCount, 8);
  assert.equal(full.answeredCount, 0);
});

test('T-584 pure logic: stack advisor detects profiles, riskFloor escalations, and uv/python fallback', () => {
  const rec = recommendProjectStack({
    brief: 'Комбайн VK Shops с FastAPI, React, Polars, Postgres, Docker, подписками и ПДн 152-ФЗ',
    productType: 'webapp',
    ndaLevel: 'strict-local-only',
    toolchain: { git: true, pwsh: true, node: true, pnpm: true, uv: true, python: false, docker: false },
  });
  assert.ok(rec.profiles.includes('ts-web'));
  assert.ok(rec.profiles.includes('py-api'));
  assert.ok(rec.profiles.includes('py-data'));
  assert.ok(rec.profiles.includes('db-stack'));
  assert.ok(rec.profiles.includes('docker-infra'));
  assert.equal(rec.riskFloor, 'Full');
  assert.equal(rec.tier, 'C3');
  assert.ok(rec.escalations.some((e) => e.includes('R-01')));
  assert.ok(rec.escalations.some((e) => e.includes('R-02')));
  assert.ok(rec.toolchainAlerts.some((a) => a.tool === 'uv' && a.level === 'info'));
  assert.ok(rec.toolchainAlerts.some((a) => a.tool === 'docker' && a.level === 'info'));
});

test('T-584 pure logic: generated SPEC.md passes lintSpecMarkdown (Lite/Standard/Full) and UI Spec passes 7/7', () => {
  const feature = generateWizardAcceptanceFeature({ displayTitle: 'Комбайн DCF', slug: 'dcf-app' });
  for (const riskProfile of ['Lite', 'Standard', 'Full']) {
    const specMd = generateWizardSpecMarkdown({
      displayTitle: 'Комбайн DCF',
      slug: 'dcf-app',
      brief: 'Универсальный сервис для работы с VK, OK и Дзен.',
      productType: 'webapp',
      profiles: ['ts-web', 'py-api'],
      tier: riskProfile === 'Full' ? 'C3' : 'C2',
      riskProfile,
      ndaLevel: 'private-cloud-ai-ok',
      referenceDocs: ['01_API_Audit.md'],
      donorPaths: ['ContentZavod 2.1'],
      createdDate: '2026-12-29',
    });
    const lint = lintSpecMarkdown(specMd, { profile: riskProfile, acceptanceTexts: [feature] });
    assert.equal(lint.counts.BLOCKER, 0, `${riskProfile} blockers: ${JSON.stringify(lint.findings)}`);
    assert.equal(lint.counts.ERROR, 0, `${riskProfile} errors: ${JSON.stringify(lint.findings)}`);
    assert.equal(lint.gateEligible, true, `${riskProfile} not gateEligible: score=${lint.score}`);
    assert.ok(lint.score >= 90, `${riskProfile} score too low: ${lint.score}`);
  }

  const uiSpec = generateWizardUiSpec({ slug: 'dcf-app', archetype: 'telemetry-finops' });
  const uiVal = validateUiSpec(uiSpec);
  assert.equal(uiVal.pass, true);
  assert.equal(uiVal.blockerCount, 0);
  assert.equal(uiVal.warnCount, 0);

  const adr = generateWizardAdrMarkdown({
    displayTitle: 'Комбайн DCF',
    slug: 'dcf-app',
    profiles: ['ts-web', 'py-api'],
    tier: 'C2',
    riskProfile: 'Standard',
    rationale: ['Выбран гибридный стек.'],
    toolchainAlerts: [],
    createdDate: '2026-12-29',
  });
  assert.ok(adr.includes('ADR-0001'));
  const tasks = generateWizardStarterTasks({ displayTitle: 'Комбайн DCF', slug: 'dcf-app', profiles: ['ts-web', 'py-api'], tier: 'C2', hasUi: true });
  assert.equal(tasks.cards.length, 3);
  assert.ok(tasks.indexMd.includes('T-001'));

  const tree = buildWizardFileTreePreview({ slug: 'dcf-app', profiles: ['ts-web', 'py-api'], clientContour: true });
  assert.ok(tree.totalFiles > 15);
  assert.ok(tree.groups.some((g) => g.id === 'design'));

  const blocked = evaluateWizardReadiness({ slug: 'BAD_NAME', githubParsed: { ok: false } });
  assert.equal(blocked.status, 'blocked');
  const ready = evaluateWizardReadiness({
    slug: 'dcf-app',
    displayTitle: 'DCF',
    profiles: ['py-api'],
    githubParsed: { ok: true, empty: false, slug: 'owner/dcf' },
    brief: 'Полноценное описание проекта для старта.',
    riskProfile: 'Standard',
    riskFloor: 'Standard',
    specLintScore: 100,
  });
  assert.equal(ready.status, 'ready');
});

test('T-584 auth policy parity: all app_workspace_action wizard sub-actions match manifest', () => {
  const mod = createWorkspacePickerModule();
  const tool = mod.tools.find((t) => t.name === 'app_workspace_action');
  assert.ok(tool);
  const cases = [
    [{ action: 'wizard_preflight' }, 'public-read'],
    [{ action: 'wizard_recommend' }, 'public-read'],
    [{ action: 'wizard_draft_load' }, 'authenticated-read'],
    [{ action: 'wizard_draft_save' }, 'authenticated-write'],
    [{ action: 'wizard_draft_clear' }, 'authenticated-write'],
    [{ action: 'create_project', dryRun: true }, 'public-read'],
    [{ action: 'create_project', dryRun: false }, 'confirmed-write'],
    [{ action: 'unknown_wizard_op' }, 'authenticated-write'],
  ];
  for (const [args, expected] of cases) {
    assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_workspace_action(args), expected, `manifest mismatch for ${args.action}`);
    assert.equal(resolveToolAuthClass('app_workspace_action', args, tool.authPolicy).authClass, expected, `module mismatch for ${args.action}`);
  }
});

test('T-584 backend E2E: preflight, recommend, redacted drafts, and create_project (parent + existing DCF)', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-wiz-e2e-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const mod = createWorkspacePickerModule();
  const registry = createModuleRegistry([mod]);
  const store = createMockStore();
  const ctx = {
    roots: { devFolderRoot: tmpDir, v2Root: tmpDir, pluginRoot: tmpDir, dataDir: tmpDir },
    store,
    sessionToken: 'wiz-test-token-1234',
  };

  // 1. Preflight checks
  const pfNew = await registry.invokeTool('app_workspace_action', {
    action: 'wizard_preflight',
    folderMode: 'create_in_parent',
    parentDir: tmpDir,
    name: 'alpha-app',
    displayTitle: 'Alpha App',
  }, ctx);
  assert.equal(pfNew.ok, true);
  assert.equal(pfNew.folderState, 'new');
  assert.ok(pfNew.toolchain && typeof pfNew.toolchain === 'object');

  const pfCloud = await registry.invokeTool('app_workspace_action', {
    action: 'wizard_preflight',
    folderMode: 'create_in_parent',
    parentDir: path.join(tmpDir, 'OneDrive'),
    name: 'BAD_SLUG',
    githubRepo: 'https://evil.example/a/b',
  }, ctx);
  assert.equal(pfCloud.ok, false);
  assert.ok(pfCloud.blockers.length >= 2);
  assert.ok(pfCloud.warnings.some((w) => w.includes('OneDrive')));

  // 2. Recommend returns 3 unique DNA concepts & linted SPEC
  const rec = await registry.invokeTool('app_workspace_action', {
    action: 'wizard_recommend',
    brief: 'Комбайн VK Shops с аналитикой, автопостингом и веб-интерфейсом.',
    productType: 'webapp',
    wizardMode: 'standard',
    name: 'dcf',
    displayTitle: 'Комбайн VK Shops (DCF)',
  }, ctx);
  assert.equal(rec.ok, true);
  assert.equal(rec.designConcepts.length, 3);
  assert.ok(rec.designConcepts.every((c) => c.portfolio_fingerprint.max_similarity === 0));
  assert.equal(rec.specLint.gateEligible, true);
  assert.equal(rec.uiSpecValidation.pass, true);
  assert.equal(rec.starterTasks.cards.length, 3);

  // 3. Draft save/load/clear requires auth and redacts secrets
  const fakeKey = ['sk', 'proj', 'ABCDEFGHIJKLMNOPQRSTUV1234'].join('-');
  await assert.rejects(
    () => registry.invokeTool('app_workspace_action', { action: 'wizard_draft_load' }, { roots: ctx.roots, store }),
    /UNAUTHORIZED/,
  );
  await registry.invokeTool('app_workspace_action', {
    action: 'wizard_draft_save',
    draft: { name: 'dcf', activeStep: 3, brief: `Бриф с ключом ${fakeKey}` },
    _appToken: ctx.sessionToken,
  }, ctx);
  const loaded = await registry.invokeTool('app_workspace_action', { action: 'wizard_draft_load', _appToken: ctx.sessionToken }, ctx);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.draft.activeStep, 3);
  assert.equal(loaded.draft.brief.includes(fakeKey), false);
  assert.ok(loaded.draft.brief.includes('REDACTED'));
  await registry.invokeTool('app_workspace_action', { action: 'wizard_draft_clear', _appToken: ctx.sessionToken }, ctx);
  const cleared = await registry.invokeTool('app_workspace_action', { action: 'wizard_draft_load', _appToken: ctx.sessionToken }, ctx);
  assert.equal(cleared.draft, null);

  // 4. create_project Case A: create_in_parent + preset empty + full wizardSpecPack
  const createdA = await registry.invokeTool('app_workspace_action', {
    action: 'create_project',
    folderMode: 'create_in_parent',
    parentDir: tmpDir,
    name: 'wiz-pack-demo',
    displayTitle: 'Демо Мастер',
    preset: 'empty',
    profiles: [],
    designArchetype: 'industrial-precision',
    brief: 'Тестовый проект с полным пакетом спецификации.',
    wizardSpecPack: {
      wizardMode: 'standard',
      specMarkdown: rec.specMarkdown,
      acceptanceFeature: rec.acceptanceFeature,
      adrMarkdown: rec.adrMarkdown,
      answers: { q_audience: 'A: Внутренний инструмент (1–5 человек)' },
      designConcept: rec.designConcepts[0],
      uiSpec: rec.uiSpec,
    },
    _appToken: ctx.sessionToken,
    confirmAction: true,
  }, ctx);
  assert.equal(createdA.ok, true);
  assert.equal(createdA.verification.specGateEligible, true);
  assert.equal(createdA.verification.uiSpecPass, true);
  const dirA = path.join(tmpDir, 'wiz-pack-demo');
  for (const rel of [
    '.df-design-dna.json',
    '.df-project-meta.json',
    '.df-spec-studio.json',
    'design/design-dna.json',
    'design/design-uispec.json',
    'design/design-brief.json',
    'design/ux-states.json',
    'spec/BRIEF.md',
    'spec/SPEC.md',
    'spec/acceptance/01-core-journey.feature',
    'docs/adr/0001-stack-selection.md',
    'tasks/INDEX.md',
    'tasks/T-001-walking-skeleton.md',
    'intake/wizard-manifest.v1.json',
  ]) {
    const st = await fs.stat(path.join(dirA, rel));
    assert.ok(st.isFile(), `Missing artifact: ${rel}`);
  }

  // 5. create_project Case B: use_existing_folder on pre-created empty uppercase folder DCF
  const existingDcf = path.join(tmpDir, 'DCF');
  await fs.mkdir(existingDcf, { recursive: true });
  const createdB = await registry.invokeTool('app_workspace_action', {
    action: 'create_project',
    folderMode: 'use_existing_folder',
    existingFolderPath: existingDcf,
    name: 'dcf',
    displayTitle: 'Комбайн VK Shops (DCF)',
    preset: 'empty',
    profiles: [],
    brief: 'Запуск в существующей пустой папке DCF.',
    _appToken: ctx.sessionToken,
    confirmAction: true,
  }, ctx);
  assert.equal(createdB.ok, true);
  assert.equal(path.resolve(createdB.activeWorkspace.path), path.resolve(existingDcf));
  const metaB = JSON.parse(await fs.readFile(path.join(existingDcf, '.df-project-meta.json'), 'utf8'));
  assert.equal(metaB.displayTitle, 'Комбайн VK Shops (DCF)');
  assert.equal(metaB.slug, 'dcf');

  // 6. create_project Case C: non-empty existing folder without adoptExisting fails recoverably
  const nonEmpty = await registry.invokeTool('app_workspace_action', {
    action: 'create_project',
    folderMode: 'use_existing_folder',
    existingFolderPath: existingDcf,
    name: 'dcf',
    preset: 'empty',
    profiles: [],
    _appToken: ctx.sessionToken,
    confirmAction: true,
  }, ctx);
  assert.equal(nonEmpty.ok, false);
  assert.equal(nonEmpty.recoverable, true);
  assert.equal(nonEmpty.code, 'PROJECT_DIR_ALREADY_EXISTS');

  // 7. adoptExisting preserves pre-existing files and redacts referenceDocs/donorPaths/answers
  const sentinelPath = path.join(existingDcf, 'spec', 'BRIEF.md');
  const sentinelBefore = await fs.readFile(sentinelPath, 'utf8');
  const fakeRefSecret = ['sk', 'proj', 'ZZZ111222333444555666'].join('-');
  const adopted = await registry.invokeTool('app_workspace_action', {
    action: 'create_project',
    folderMode: 'use_existing_folder',
    existingFolderPath: existingDcf,
    adoptExisting: true,
    name: 'dcf',
    displayTitle: 'Overwritten Title',
    preset: 'empty',
    profiles: [],
    brief: 'New brief that must NOT overwrite existing BRIEF.md.',
    referenceDocs: [`doc-${fakeRefSecret}.md`],
    donorPaths: [`donor-${fakeRefSecret}`],
    wizardSpecPack: {
      wizardMode: 'standard',
      answers: { q_audience: `A: ${fakeRefSecret}` },
    },
    _appToken: ctx.sessionToken,
    confirmAction: true,
  }, ctx);
  assert.equal(adopted.ok, true);
  assert.equal(await fs.readFile(sentinelPath, 'utf8'), sentinelBefore);
  const manifestRaw = await fs.readFile(path.join(existingDcf, 'intake', 'wizard-manifest.v1.json'), 'utf8');
  const studioRaw = await fs.readFile(path.join(existingDcf, '.df-spec-studio.json'), 'utf8');
  assert.equal(manifestRaw.includes(fakeRefSecret), false);
  assert.equal(studioRaw.includes(fakeRefSecret), false);
  assert.ok(manifestRaw.includes('REDACTED'));
  assert.ok(studioRaw.includes('REDACTED'));
});

test('T-584 UI contract & Design Studio PREMIUM lint on wizard views', () => {
  const html = renderCreateProjectView(
    { summaries: { 'workspace-picker': { defaultParentDir: 'I:\\Projects' } } },
    {
      cp: {
        activeStep: 1,
        ndaLevel: 'strict-local-only',
        lastCreated: {
          ok: true,
          slug: 'dcf',
          displayTitle: 'Комбайн DCF',
          activeWorkspace: { path: 'I:\\DCF' },
          filesWritten: ['spec/SPEC.md'],
          verification: { specScore: 100, specGateEligible: true, uiSpecPass: true, uiSpecBlockers: 0 },
        },
      },
    },
  );
  for (const id of ['cp-parent-input', 'cp-name-input', 'cp-github-repo', 'cp-init-git', 'cp-design-archetype', 'cp-lead-provider', 'cp-lead-model', 'cp-brief', 'cp-display-title', 'cp-product-type', 'cp-wizard-mode', 'cp-spec-draft']) {
    assert.ok(html.includes(`id="${id}"`), `Wizard UI missing #${id}`);
  }
  assert.ok(html.includes('df-wiz-stepper'));
  assert.ok(html.includes('open-spec-studio'));
  assert.ok(html.includes('strict-local-only'));
  assert.ok(html.includes('df-wiz-success'));

  const lint = lintFiles([
    path.join(CC_ROOT, 'src', 'ui', 'views', 'create-project-view.mjs'),
    path.join(CC_ROOT, 'src', 'ui', 'views', 'create-project-wizard-steps.mjs'),
  ]);
  assert.equal(lint.pass, true, `Wizard UI lint failed: ${JSON.stringify(lint.findings)}`);
});
