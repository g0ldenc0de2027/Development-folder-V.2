import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { generate18MultiAccentThemes, solveAccentForTheme } from '../design-system/contrast-solver.mjs';
import {
  FSM_REGISTRY,
  createAccordionMachine,
  createApprovalMachine,
  createButtonMachine,
  createComboboxMachine,
  createDialogMachine,
  createDrawerMachine,
  createInputMachine,
  createMenuMachine,
  createSplitterMachine,
  createStreamMachine,
  createTableMachine,
  createTabsMachine,
  createToastQueueMachine,
  createTooltipMachine,
} from '../design-system/fsm.mjs';
import { DF_STROKE_24_ICONS, buildIconSpriteSvg, listIcons, renderIconSvg } from '../design-system/icons.mjs';
import { getComponentPackage, installComponentToProject } from '../design-system/registry-templates.mjs';
import {
  apcaContrastLc,
  buildTokens,
  checkCssTokenReferences,
  compositeOver,
  contrastRatio,
  oklchToSrgb,
  srgbToHex,
} from '../design-system/generate.mjs';
import { computePortfolioSimilarity, searchDesignCatalog, synthesizeConcepts } from '../design-system/synthesizer.mjs';
import { compileDnaBundle, compileDnaToTokenDoc } from '../design-system/dna-compiler.mjs';
import {
  MAX_PORTFOLIO_BYTES,
  loadPortfolioFingerprints,
  readPortfolioRegistryStrict,
  registerPortfolioFingerprint,
} from '../design-system/portfolio-registry.mjs';
import { compileAllTargets } from '../design-system/targets.mjs';
import { validateUiSpec } from '../design-system/uispec-validator.mjs';
import {
  SLOP_RULES,
  applySafeCodemods,
  buildAuditV1Report,
  computeIndependentRubric,
  fixFiles,
  lintSource,
  scanFoundations,
  toSarif210,
} from '../design-system/validate.mjs';
import { runVisualGate, validateEvidenceReceipt } from '../design-system/visual-gate.mjs';
import { importVariablesToTokenDoc } from '../design-system/variables-importer.mjs';
import { studyDesignSnapshot } from '../design-system/study.mjs';
import { ControlConfigStore } from '../src/core/config-store.mjs';
import { createDesignSystemModule } from '../src/modules/design-system.mjs';
import { createControlCenterContext, createControlCenterMcpServer } from '../src/server/mcp-server.mjs';
import { getView } from '../src/ui/views/registry.mjs';
import '../src/ui/views/design-system-view.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(THIS_DIR, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(CC_ROOT, '..');

// Re-baselined to main @ 1f72a9c before T-533 Spec Studio Wave 1 (+120 KiB raw / +50 KiB gzip budget preserved).
const BASELINE_RAW_BYTES = 1263797;
const BASELINE_GZIP_BYTES = 335823;
const MAX_DELTA_RAW_BYTES = 120 * 1024;
const MAX_DELTA_GZIP_BYTES = 50 * 1024;

test('AT-DS-01: all 7 design.* JSON schemas are Draft 2020-12 with unique $id and additionalProperties=false', async () => {
  const schemaNames = [
    'design.brief.v1.schema.json',
    'design.dna.v1.schema.json',
    'design.uispec.v1.schema.json',
    'design.tokens.dtcg.v2025.schema.json',
    'design.audit.v1.schema.json',
    'design.evidence.v1.schema.json',
    'design.registry.v1.schema.json',
  ];
  const seenIds = new Set();
  for (const name of schemaNames) {
    const raw = await fs.readFile(path.join(REPO_ROOT, 'contracts', name), 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.$schema, 'https://json-schema.org/draft/2020-12/schema', name);
    assert.equal(parsed.type, 'object', name);
    assert.equal(parsed.additionalProperties, false, name);
    assert.ok(parsed.$id && !seenIds.has(parsed.$id), name);
    seenIds.add(parsed.$id);
  }
});

test('AT-DS-02 & AT-DS-06: generate.mjs --check passes, CSS <= 22 KiB, motion/density vars exist, 6 dist files match SHA-256', async () => {
  const genPath = path.join(CC_ROOT, 'design-system', 'generate.mjs');
  const manifestPath = path.join(CC_ROOT, 'design-system', 'dist', 'tokens.manifest.json');
  const hasDist = await fs.access(manifestPath).then(() => true, () => false);
  if (!hasDist) {
    const buildRun = spawnSync(process.execPath, [genPath], { encoding: 'utf8' });
    assert.equal(buildRun.status, 0, buildRun.stderr || buildRun.stdout);
  }
  const checkRun = spawnSync(process.execPath, [genPath, '--check'], {
    encoding: 'utf8',
  });
  assert.equal(checkRun.status, 0, checkRun.stderr || checkRun.stdout);

  const built = buildTokens();
  assert.equal(built.errors.length, 0);
  const css = built.files['df-tokens.css'];
  assert.ok(Buffer.byteLength(css, 'utf8') <= 22 * 1024, `CSS exceeds 22 KiB: ${Buffer.byteLength(css, 'utf8')}`);
  assert.ok(css.includes('--df-motion-duration-fast:'));
  assert.ok(css.includes('--df-motion-ease-standard:'));
  assert.ok(css.includes('--df-density-scale:'));
  assert.ok(css.includes('prefers-reduced-transparency: reduce'));
  assert.ok(css.includes('forced-colors: active'));
  assert.ok(css.includes(':lang(ar)'));
  assert.equal(css.includes('--df-semantic-'), false, 'Duplicate semantic alias prefix must not be emitted');

  for (const fileName of [
    'df-tokens.css',
    'tokens.catalog.json',
    'tokens.listing.json',
    'contrast-report.json',
    'themes-18.json',
    'tokens.manifest.json',
  ]) {
    const onDisk = await fs.readFile(path.join(CC_ROOT, 'design-system', 'dist', fileName), 'utf8');
    assert.equal(onDisk, built.files[fileName], `Drift in ${fileName}`);
  }
});

test('AT-DS-03, AT-DS-04 & AT-DS-05: OKLCH sRGB gamma, unrounded WCAG threshold (2.999 != 3.0), alpha composite, and APCA Lc', async () => {
  const [r, g, b] = oklchToSrgb(0.5, 0, 0);
  assert.ok(r > 0.35 && r < 0.43, `Expected gamma-encoded sRGB, got ${r}`);
  assert.ok(Math.abs(r - g) < 1e-6 && Math.abs(g - b) < 1e-6);

  const justBelow = contrastRatio('#959595', '#FFFFFF');
  assert.ok(justBelow > 2.95 && justBelow < 3.0, `Expected ~2.99, got ${justBelow}`);
  assert.equal(justBelow >= 3.0, false, 'Must not round up before threshold comparison');

  const comp = compositeOver([0, 0, 0, 0.5], [255, 255, 255]);
  assert.ok(comp[0] >= 127 && comp[0] <= 128);

  const lcDarkOnLight = apcaContrastLc('#080B0F', '#FFFFFF');
  const lcLightOnDark = apcaContrastLc('#F5F6F8', '#151A21');
  assert.ok(lcDarkOnLight > 95, `Expected Lc > 95, got ${lcDarkOnLight}`);
  assert.ok(lcLightOnDark < -90, `Expected Lc < -90, got ${lcLightOnDark}`);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-t0-'));
  try {
    const badTokensPath = path.join(tmpDir, 'bad.tokens.json');
    const badDoc = {
      $extensions: {
        'com.df.design': {
          name: 'Bad',
          version: '1.0.0',
          defaultTheme: 'light',
          themes: { light: { 'ink.ui': '{primitive.c.fg}', 'bg.panel': '{primitive.c.bg}' } },
          contrastPairs: [{ id: 'border on panel', fg: 'ink.ui', bg: 'bg.panel', min: 3.0 }],
        },
      },
      primitive: {
        c: {
          fg: { $type: 'color', $value: { hex: '#959595' } },
          bg: { $type: 'color', $value: { hex: '#FFFFFF' } },
        },
      },
      semantic: {
        ink: { ui: { $type: 'color', $value: '{primitive.c.fg}' } },
        bg: { panel: { $type: 'color', $value: '{primitive.c.bg}' } },
      },
      component: {},
    };
    await fs.writeFile(badTokensPath, JSON.stringify(badDoc), 'utf8');
    const badBuilt = buildTokens(badTokensPath);
    assert.ok(badBuilt.errors.some((e) => e.includes('CONTRAST_WCAG_FAIL')));
    assert.equal(srgbToHex([1, 1, 1]), '#FFFFFF');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Wave 1: 18 multi-accent themes pass WCAG+APCA solver and 6 cross-platform targets compile cleanly', () => {
  const solved = solveAccentForTheme({ hue: 250, chroma: 0.17, surfaceHex: '#FFFFFF', fgHex: '#FFFFFF', preferDarker: true });
  assert.ok(solved.wcagFgRaw >= 4.5 && solved.apcaFg >= 75);

  const themes18 = generate18MultiAccentThemes();
  assert.equal(themes18.totalCombinations, 18);
  assert.equal(themes18.allPassed, true);
  assert.equal(themes18.defaultSchemeId, 'blue-light');

  const built = buildTokens();
  const targets = compileAllTargets(built);
  assert.ok(targets['df-theme.tailwind.css'].includes('@theme inline {'));
  assert.ok(targets['df-theme.tailwind.css'].includes('@custom-variant dark'));
  assert.ok(targets['df-theme.tailwind.css'].includes('@layer tokens, base, components;'));
  assert.ok(targets['df-tokens.ts'].includes('export const DF_TOKENS'));
  assert.ok(targets['df_tokens.g.dart'].includes('ThemeExtension<DfTokens>') && targets['df_tokens.g.dart'].includes('EdgeInsetsDirectional'));
  assert.ok(targets['DfTokens.g.xaml'].includes('ThemeDictionaries') && targets['DfTokens.g.xaml'].includes('HighContrast'));
  assert.ok(targets['DfTokens.swift'].includes('struct DfTokens: Sendable') && targets['DfTokens.swift'].includes('EnvironmentKey'));
  assert.ok(targets['DfTokens.kt'].includes('data class DfTokens') && targets['DfTokens.kt'].includes('staticCompositionLocalOf'));
  assert.ok(JSON.parse(targets['df-cli-theme.json']).respectsNoColor === true);
  assert.ok(JSON.parse(targets['df-variables.dtcg.json']).semantic);
});

test('Wave 2: BM25 search, 3 contrasting Design DNA concepts (<0.35), 7-pass UI Spec, FSMs, and SARIF 2.1.0', async () => {
  const bm25 = searchDesignCatalog('fintech analytics telemetry', 3);
  assert.equal(bm25.length, 3);
  assert.equal(bm25[0].id, 'telemetry-finops');

  const firstSynth = synthesizeConcepts({ project_id: 'alpha', domain: 'devtools ide control-plane', identity_mode: 'bespoke' }, []);
  assert.equal(firstSynth.concepts.length, 3);
  assert.equal(new Set(firstSynth.concepts.map((c) => c.archetype)).size, 3);

  const dnaSchema = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'contracts', 'design.dna.v1.schema.json'), 'utf8'));
  const auditSchema = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'contracts', 'design.audit.v1.schema.json'), 'utf8'));
  const regSchema = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'contracts', 'design.registry.v1.schema.json'), 'utf8'));

  const assertSchemaKeys = (obj, schema, label) => {
    for (const k of schema.required || []) assert.ok(k in obj, `${label} missing ${k}`);
    if (schema.additionalProperties === false && schema.properties) {
      for (const k of Object.keys(obj)) assert.ok(k in schema.properties, `${label} unexpected prop ${k}`);
    }
  };

  assert.equal(firstSynth.previews?.length, 3);
  assertSchemaKeys(firstSynth.concepts[0], dnaSchema, 'design.dna.v1');
  const archetypesData = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'archetypes.json'), 'utf8'));
  const expectedArchetypeIds = (archetypesData.archetypes || archetypesData).map((a) => a.id).sort();
  assert.equal(expectedArchetypeIds.length, 18);
  assert.deepEqual([...dnaSchema.properties.archetype.enum].sort(), expectedArchetypeIds, 'design.dna.v1 archetype enum must match all 18 archetypes.json IDs');
  const regData = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'registry.json'), 'utf8'));
  assertSchemaKeys(regData, regSchema, 'design.registry.v1');

  const secondSynth = synthesizeConcepts(
    { project_id: 'beta', domain: 'devtools ide control-plane', identity_mode: 'bespoke' },
    [firstSynth.concepts[0]],
  );
  assert.ok(secondSynth.concepts.every((c) => c.portfolio_fingerprint.max_similarity < 0.35));
  assert.ok(computePortfolioSimilarity(firstSynth.concepts[0], firstSynth.concepts[0]) === 1);

  const goodSpec = {
    schema_id: 'design.uispec.v1',
    project_id: 'alpha',
    direction_lock_id: 'dna-1',
    archetype: 'industrial-precision',
    locales: ['ru', 'en', 'ar'],
    declared_states: ['default', 'loading', 'empty', 'error', 'success'],
    routes: [{
      id: 'home',
      path: '/',
      nav_depth: 2,
      card_nesting_depth: 2,
      zones: [{ zone_id: 'main', primary_cta_count: 1, primary_cta_label: 'Создать отчёт', components: ['app-shell', 'primary-button', 'virtualized-table'] }],
    }],
  };
  assert.equal(validateUiSpec(goodSpec, { dna: firstSynth.concepts[0] }).pass, true);

  const badSpec = {
    schema_id: 'wrong',
    project_id: 'alpha',
    archetype: 'editorial-swiss',
    declared_states: ['default'],
    rights_status: 'unknown',
    routes: [{ id: 'bad', path: '/x', nav_depth: 5, card_nesting_depth: 3, zones: [{ zone_id: 'z', primary_cta_count: 3, components: ['nonexistent-widget'] }] }],
  };
  const badRes = validateUiSpec(badSpec, { dna: firstSynth.concepts[0] });
  assert.equal(badRes.pass, false);
  assert.ok(badRes.blockerCount >= 6);
  assert.ok(badRes.issues.some((i) => i.evidence.includes('routes[0].zones[0].components[0]')));

  // FSM machines
  const dlg = createDialogMachine();
  assert.equal(dlg.send({ type: 'OPEN', triggerId: 'btn1' }).open, true);
  assert.equal(dlg.send({ type: 'ESCAPE' }).open, false);

  const tabsRtl = createTabsMachine({ tabs: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], initialTab: 'a', dir: 'rtl' });
  assert.equal(tabsRtl.send({ type: 'ARROW_LEFT' }).focusedId, 'b'); // In RTL, ArrowLeft advances forward

  const cb = createComboboxMachine({ items: [{ id: '1', label: 'Alpha' }, { id: '2', label: 'Beta' }] });
  assert.equal(cb.send({ type: 'INPUT', value: 'bet' }).filteredCount, 1);
  assert.equal(cb.send({ type: 'SELECT' }).selectedId, '2');

  const tq = createToastQueueMachine({ maxVisible: 2 });
  tq.send({ type: 'PUSH', message: '1' });
  tq.send({ type: 'PUSH', message: '2' });
  assert.equal(tq.send({ type: 'PUSH', message: '3' }).visible.length, 2);

  // SARIF 2.1.0 relative URI and audit.v1
  const rep = lintSource('<style>.a{margin-left:4px}</style>', path.join(CC_ROOT, 'sample.html'));
  const sarif = toSarif210({ findings: rep.findings }, CC_ROOT);
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, 'sample.html');
  const auditV1 = buildAuditV1Report({ sourceSha: 'abcdef1', lintReport: rep, contrastPass: true });
  assert.equal(auditV1.schema_id, 'design.audit.v1');
  assert.equal(auditV1.status, 'FAIL');
  assertSchemaKeys(auditV1, auditSchema, 'design.audit.v1');
});

test('AT-DS-07: validate.mjs detects slop/bypass/primitive leaks and exits 1 even with --json or --score', async () => {
  const dirtyHtml = `
    <style>
      .card {
        color: var(--df-p-color-neutral-900);
        margin-left: 12px;
        transition: all 0.2s;
        background: linear-gradient(135deg, #8b5cf6, #ec4899);
        backdrop-filter: blur(12px);
        box-shadow: 0 24px 48px rgba(0,0,0,0.4);
      }
    </style>
    <button onclick="x()">🚀 Запустить</button>
    <div onclick="y()">Lorem ipsum синергия</div>
  `;
  const res = lintSource(dirtyHtml, 'bad-screen.html');
  assert.equal(res.verdict, 'FAIL');
  const ruleIds = new Set(res.findings.map((f) => f.rule));
  for (const r of ['DS-SLOP-02', 'DS-SLOP-06', 'DS-SLOP-08', 'DS-SLOP-09', 'DS-SLOP-10', 'DS-SLOP-11', 'DS-SLOP-16', 'DS-SLOP-17', 'DS-SLOP-19', 'DS-SLOP-20', 'DS-A11Y-01', 'DS-A11Y-02']) {
    assert.ok(ruleIds.has(r), `Missing ${r}`);
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-lint-'));
  try {
    const file = path.join(tmpDir, 'bad.html');
    await fs.writeFile(file, dirtyHtml, 'utf8');
    const validator = path.join(CC_ROOT, 'design-system', 'validate.mjs');
    const jsonRun = spawnSync(process.execPath, [validator, '--json', file], { encoding: 'utf8' });
    assert.equal(jsonRun.status, 1, '--json must exit 1 on failure');
    assert.equal(JSON.parse(jsonRun.stdout).pass, false);

    const scoreRun = spawnSync(process.execPath, [validator, '--score', file], { encoding: 'utf8' });
    assert.equal(scoreRun.status, 1, '--score must exit 1 on failure');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('AT-DS-08 & Self-Audit: Plane 2 isolation + zero blockers in design-system-view.mjs', async () => {
  const viewPath = path.join(CC_ROOT, 'src', 'ui', 'views', 'design-system-view.mjs');
  const viewCode = await fs.readFile(viewPath, 'utf8');
  assert.equal(/['"]node:/.test(viewCode), false);
  assert.equal(/df-runner|config-store|mcp-server/.test(viewCode), false);

  const selfLint = lintSource(viewCode, viewPath);
  assert.equal(selfLint.blockerCount, 0, `Self-lint blockers: ${JSON.stringify(selfLint.findings)}`);

  const cssRaw = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'styles.css'), 'utf8');
  const dsCssStart = cssRaw.indexOf('/* DF Design Studio v2.0');
  assert.ok(dsCssStart > 0);
  const dsCssLint = lintSource(cssRaw.slice(dsCssStart), 'styles.css');
  assert.equal(dsCssLint.verdict, 'PREMIUM', `styles.css DS section lint failed: ${JSON.stringify(dsCssLint.findings)}`);
  assert.equal(dsCssLint.score, 10);
  assert.equal(dsCssLint.blockerCount, 0);
  assert.equal(dsCssLint.findings.length, 0);

  const scan = scanFoundations(path.join(CC_ROOT, 'design-system'));
  assert.ok(scan.scannedFiles >= 1);

  const view = getView('design-system');
  assert.ok(view);
  const html = view.render({
    dsSubtab: 'tokens',
    dashboard: {
      summaries: {
        'design-system': {
          enabled: true,
          preferences: { enabled: true, theme: 'light', density: 'compact', previewRtl: true },
          stats: { staticTokens: 194, semanticTokens: 107, componentTokens: 39, contrastPairs: 114, multiAccentSchemes: 18, cssBytes: 21836 },
          manifestSha256: 'abcdef1234567890',
          contrastAllPassed: true,
          contrastRows: { light: [{ id: 'text.primary on panel', ratioDisplay: 17.48, apcaLc: 100.3, pass: true }] },
          themes18: [{ id: 'blue-light', label: 'Синий', theme: 'light', isDefault: true, accentPrimary: '#1B52BE', checks: { fgOnPrimaryWcag: 7.4, fgOnPrimaryApcaLc: 89 } }],
          registryComponents: [{ id: 'primary-button', category: 'input', maturity: 'stable', fsm_spec: 'button-fsm', a11y_roles: ['button'] }],
          tokenListingCount: 340,
          tokensSample: [{ id: 'semantic.text.primary', cssVar: '--df-text-primary', layer: 'semantic', themes: { light: '#0D1015' } }],
          doesNotDo: ['Не меняет исходники'],
        },
      },
    },
  });
  assert.ok(html.includes('Synthetic preview (fixture-only · read-only)'));
  assert.ok(html.includes('dir="rtl"'));
  assert.ok(html.includes('<bdi dir="ltr"'));
  assert.ok(html.includes('role="tablist"') && html.includes('aria-pressed='));
  assert.equal(/\sstyle=/.test(html), false, 'Rendered Design Studio UI must have zero inline style= attributes');
});

test('AT-DS-09 & AT-DS-10: MCP action contract (all 10 actions), strict schema rejection, and Rollback Drill AC-13', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-mod-'));
  try {
    const roots = { pluginRoot: CC_ROOT, dataDir: tmpDir, v2Root: REPO_ROOT, configured: true };
    const store = new ControlConfigStore({ roots });
    const mod = createDesignSystemModule();
    const ctx = { roots, store };

    const summaryBefore = await mod.getSummary(ctx);
    assert.equal(summaryBefore.descriptor.id, 'design-system');
    assert.equal(summaryBefore.data.themes18.length, 18);
    assert.equal(summaryBefore.data.registryComponents.length, 28);

    const themesRes = await mod.tools[0].handler({ action: 'get_themes_18' }, ctx);
    assert.equal(themesRes.themes18.totalCombinations, 18);

    const regRes = await mod.tools[0].handler({ action: 'get_registry', category: 'ai-native' }, ctx);
    assert.equal(regRes.components.length, 4);

    const bm25Res = await mod.tools[0].handler({ action: 'search_catalog', query: 'editorial publishing' }, ctx);
    assert.equal(bm25Res.results[0].id, 'editorial-swiss');

    const synthRes = await mod.tools[0].handler({ action: 'synthesize_concepts', domain: 'devtools ide', identityMode: 'bespoke' }, ctx);
    assert.equal(synthRes.concepts.length, 3);

    const disabledRes = await mod.tools[0].handler({ action: 'set_preferences', enabled: false }, ctx);
    assert.equal(disabledRes.preferences.enabled, false);
    const summaryDisabled = await mod.getSummary(ctx);
    assert.equal(summaryDisabled.descriptor.status, 'paused');
    assert.equal(summaryDisabled.descriptor.badge, 'ROLLBACK');

    const restoredRes = await mod.tools[0].handler({ action: 'set_preferences', enabled: true, theme: 'dark', density: 'compact', accentId: 'teal' }, ctx);
    assert.equal(restoredRes.preferences.enabled, true);
    assert.equal(restoredRes.preferences.accentId, 'teal');

    const normalizedCfg = store.normalize ? store.normalize({}) : null;
    assert.equal(normalizedCfg === null || typeof normalizedCfg === 'object', true);

    const mcpCtx = createControlCenterContext(roots);
    assert.ok(mcpCtx.registry.modules.some((m) => m.id === 'design-system'));
    createControlCenterMcpServer(mcpCtx);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('AT-DS-11: dist/app.html passes CSP/no-CDN invariants and bundle delta stays within <= +120 KiB raw / <= +50 KiB gzip', async () => {
  const htmlPath = path.join(CC_ROOT, 'dist', 'app.html');
  const rawBuf = await fs.readFile(htmlPath);
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  const html = rawBuf.toString('utf8');

  assert.ok(html.includes('http-equiv="Content-Security-Policy"'));
  assert.equal(/<script[^>]+src\s*=|<link[^>]+href\s*=\s*["']https?:/i.test(html), false);
  assert.ok(html.includes('--df-text-primary'));

  const deltaRaw = rawBuf.length - BASELINE_RAW_BYTES;
  const deltaGzip = gzBuf.length - BASELINE_GZIP_BYTES;
  assert.ok(deltaRaw <= MAX_DELTA_RAW_BYTES, `Raw bundle delta ${deltaRaw} B exceeds ${MAX_DELTA_RAW_BYTES} B`);
  assert.ok(deltaGzip <= MAX_DELTA_GZIP_BYTES, `Gzip bundle delta ${deltaGzip} B exceeds ${MAX_DELTA_GZIP_BYTES} B`);
});

test('Wave 1 (T-446): DNA -> Tokens compiler builds contrast-verified bespoke tokens across all 8 archetypes', async () => {
  const archetypesRaw = await fs.readFile(path.join(CC_ROOT, 'design-system', 'archetypes.json'), 'utf8');
  const { archetypes } = JSON.parse(archetypesRaw);
  const baseDoc = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'tokens', 'df.tokens.json'), 'utf8'));

  const seenCss = new Set();
  for (const arch of archetypes) {
    const dna = {
      schema_id: 'design.dna.v1',
      project_id: `test-${arch.id}`,
      archetype: arch.id,
      direction_lock: true,
      axes: {
        domain_mood: arch.domainMood,
        grid: arch.grid,
        density: arch.density,
        typography: arch.typography,
        color: {
          space: 'oklch',
          neutral_hue: arch.color.neutral_hue,
          neutral_chroma: arch.color.neutral_chroma,
          accent_hue: arch.color.accent_hue,
          accent_chroma: arch.color.accent_chroma,
          themes: ['light', 'dark', 'high-contrast'],
        },
        surfaces: arch.surfaces,
      },
      portfolio_fingerprint: { vector_hash: 'a'.repeat(64), max_similarity: 0 },
    };
    const tokenDoc = compileDnaToTokenDoc(dna, baseDoc);
    assert.ok(tokenDoc.$extensions['com.df.design'].archetype === arch.id);

    const bundle = compileDnaBundle(dna, { targets: ['tailwind-v4', 'ts', 'variables'] });
    assert.equal(bundle.ok, true);
    assert.equal(bundle.contrastAllPassed, true);
    assert.ok(bundle.files['df-theme.tailwind.css'].includes('@theme inline {'));
    assert.ok(bundle.files['df-tokens.ts'].includes('export const DF_TOKENS'));
    assert.ok(bundle.files['df-variables.dtcg.json'].includes('com.df.modes'));
    seenCss.add(bundle.files['df-theme.tailwind.css']);
  }
  assert.ok(seenCss.size >= 4, 'Bespoke archetypes must produce distinct compiled token CSS');
});

test('Wave 1 (T-446): Portfolio fingerprint registry persists atomically, shifts duplicate DNA hues, and rejects symlinks', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-pf-'));
  try {
    const regPath = path.join(tmpDir, 'fingerprints.json');
    assert.deepEqual(loadPortfolioFingerprints(regPath), []);

    const first = synthesizeConcepts({ project_id: 'alpha-app', domain: 'devtools ide', identity_mode: 'bespoke' }, []);
    assert.equal(first.concepts.length, 3);
    const saved = registerPortfolioFingerprint(first.concepts[0], regPath);
    assert.equal(saved.ok, true);
    assert.equal(saved.count, 1);

    const loaded = loadPortfolioFingerprints(regPath);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].project_id, 'alpha-app');

    const second = synthesizeConcepts({ project_id: 'beta-app', domain: 'devtools ide', identity_mode: 'bespoke' }, null, { registryPath: regPath });
    assert.equal(second.concepts.length, 3);
    assert.equal(second.allBelowPortfolioThreshold, true, 'Second project must stay < 0.35 similarity vs persisted portfolio');

    const entries = await fs.readdir(tmpDir);
    assert.equal(entries.some((f) => f.endsWith('.tmp')), false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Wave 2 (T-447): All 14 accessible RTL-aware FSMs enforce keyboard, permission, and state invariants', () => {
  assert.equal(Object.keys(FSM_REGISTRY).length, 14);
  for (const factory of Object.values(FSM_REGISTRY)) assert.equal(typeof factory, 'function');

  // splitter-fsm RTL reversal
  const spLtr = createSplitterMachine({ initial: 50, step: 10, dir: 'ltr' });
  assert.equal(spLtr.send({ type: 'ARROW_RIGHT' }).position, 60);
  const spRtl = createSplitterMachine({ initial: 50, step: 10, dir: 'rtl' });
  assert.equal(spRtl.send({ type: 'ARROW_RIGHT' }).position, 40);

  // button-fsm blocks activation when loading or disabled
  const btn = createButtonMachine({ loading: true });
  btn.send({ type: 'PRESS_START' });
  assert.equal(btn.send({ type: 'PRESS_END' }).activations, 0);
  btn.send({ type: 'SET_LOADING', value: false });
  assert.equal(btn.send({ type: 'ACTIVATE' }).activations, 1);

  // input-fsm validation
  const inp = createInputMachine({ required: true });
  assert.equal(inp.send({ type: 'SUBMIT' }).status, 'error');
  inp.send({ type: 'CHANGE', value: 'hello' });
  assert.equal(inp.getState().error, null);

  // table-fsm sort/filter/select
  const tbl = createTableMachine({ rows: [{ id: 1, name: 'B' }, { id: 2, name: 'A' }] });
  assert.equal(tbl.send({ type: 'SORT', column: 'name' }).visibleRows[0].id, 2);
  assert.equal(tbl.send({ type: 'FILTER', query: 'B' }).totalRows, 1);
  assert.deepEqual(tbl.send({ type: 'SELECT_ROW', id: 1 }).selectedIds, [1]);

  // stream-fsm chunk & abort
  const st = createStreamMachine();
  assert.equal(st.send({ type: 'START' }).status, 'loading');
  assert.equal(st.send({ type: 'CHUNK', data: 'ok' }).status, 'partial');
  assert.equal(st.send({ type: 'ABORT' }).aborted, true);
  assert.equal(st.send({ type: 'COMPLETE' }).status, 'partial');

  // approval-fsm permission gate & optimistic commit
  const ap = createApprovalMachine({ hasPermission: false });
  assert.equal(ap.send({ type: 'APPROVE' }).status, 'no-permission');
  ap.send({ type: 'SET_PERMISSION', value: true });
  assert.equal(ap.send({ type: 'APPROVE', optimistic: true }).status, 'optimistic');
  assert.equal(ap.send({ type: 'COMMIT' }).status, 'success');

  // menu-fsm skips disabled items
  const mn = createMenuMachine({ items: [{ id: 'a' }, { id: 'b', disabled: true }, { id: 'c' }] });
  assert.equal(mn.send({ type: 'OPEN' }).activeId, 'a');
  assert.equal(mn.send({ type: 'ARROW_DOWN' }).activeId, 'c');

  // accordion-fsm single-expanded invariant
  const ac = createAccordionMachine({ items: ['s1', 's2'], multiple: false });
  assert.deepEqual(ac.send({ type: 'OPEN', id: 's1' }).openIds, ['s1']);
  assert.deepEqual(ac.send({ type: 'OPEN', id: 's2' }).openIds, ['s2']);

  // tooltip-fsm keyboard instant open vs hover delay
  const tt = createTooltipMachine({ delayMs: 200 });
  assert.equal(tt.send({ type: 'POINTER_ENTER' }).open, false);
  assert.equal(tt.send({ type: 'TIMER_FIRE' }).open, true);
  assert.equal(tt.send({ type: 'ESCAPE' }).open, false);
  assert.equal(tt.send({ type: 'FOCUS' }).open, true);

  // drawer-fsm logical sides
  const dr = createDrawerMachine({ side: 'start' });
  assert.equal(dr.send({ type: 'OPEN', triggerId: 'btn-1' }).open, true);
  assert.equal(dr.send({ type: 'SET_SIDE', side: 'end' }).side, 'end');
  assert.equal(dr.send({ type: 'ESCAPE' }).open, false);
});

test('Wave 2 (T-447): df-stroke-24 icon library has 60+ safe SVG icons with RTL mirror flags and sprite export', () => {
  const all = listIcons();
  assert.ok(all.length >= 60, `Expected >= 60 icons, got ${all.length}`);
  for (const meta of all) {
    const svg = renderIconSvg(meta.id, { dir: 'ltr' });
    assert.ok(svg.includes('viewBox="0 0 24 24"'), meta.id);
    assert.equal(/<script|\son[a-z]+=|javascript:|#[0-9a-f]{3,8}/i.test(svg), false, `Unsafe SVG in ${meta.id}`);
  }
  assert.equal(DF_STROKE_24_ICONS['arrow-right'].mirrorRtl, true);
  assert.ok(renderIconSvg('arrow-right', { dir: 'rtl' }).includes('df-icon-rtl-flip'));
  assert.equal(DF_STROKE_24_ICONS.check.mirrorRtl, false);
  assert.equal(renderIconSvg('check', { dir: 'rtl' }).includes('df-icon-rtl-flip'), false);

  const sprite = buildIconSpriteSvg(['home', 'search', 'arrow-right']);
  assert.ok(sprite.includes('<symbol id="df-icon-home"') && sprite.includes('data-rtl-mirror="true"'));
});

test('Wave 2 (T-447): All 28 registry templates pass Anti-Slop linter (0 blockers) and install safely with DryRun/skip/force', async () => {
  const reg = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'registry.json'), 'utf8'));
  assert.equal(reg.components.length, 28);
  for (const comp of reg.components) {
    const pkg = getComponentPackage(comp.id, { platform: 'web' });
    assert.equal(pkg.ok, true, comp.id);
    assert.ok(pkg.files.length >= 2, `Expected CSS+TS for ${comp.id}`);
    for (const f of pkg.files) {
      if (f.path.endsWith('.css') || f.path.endsWith('.ts')) {
        const rep = lintSource(f.content, path.basename(f.path));
        assert.equal(rep.blockerCount, 0, `${comp.id}/${f.path} had blockers: ${JSON.stringify(rep.findings)}`);
      }
    }
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-add-'));
  try {
    await fs.writeFile(path.join(tmpDir, 'components.json'), JSON.stringify({ aliases: { ui: '@/src/ui', lib: '@/src/lib' } }), 'utf8');
    const dry = installComponentToProject('native-dialog', { projectRoot: tmpDir, dryRun: true });
    assert.equal(dry.status, 'dry_run');
    assert.equal((await fs.readdir(tmpDir)).length, 1, 'DryRun must leave disk untouched');

    const inst1 = installComponentToProject('native-dialog', { projectRoot: tmpDir });
    assert.equal(inst1.status, 'installed');
    assert.ok(inst1.created.some((p) => p === 'src/ui/native-dialog.css'));
    assert.ok(inst1.created.some((p) => p === 'src/lib/fsm/dialog-fsm.mjs'));

    const inst2 = installComponentToProject('native-dialog', { projectRoot: tmpDir });
    assert.equal(inst2.created.length, 0);
    assert.ok(inst2.skippedExisting.length >= 2);

    const inst3 = installComponentToProject('native-dialog', { projectRoot: tmpDir, force: true });
    assert.ok(inst3.overwritten.length >= 2);

    // Reject path traversal in components.json aliases
    await fs.writeFile(path.join(tmpDir, 'components.json'), JSON.stringify({ aliases: { ui: '../../evil' } }), 'utf8');
    assert.throws(() => installComponentToProject('primary-button', { projectRoot: tmpDir }), /UNSAFE_COMPONENT_ALIAS/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Wave 3 (T-448): Anti-Slop Linter v2 covers all 35 DS-SLOP-01..35 rules and computes independent 8-axis rubric', async () => {
  const ruleIds = new Set(SLOP_RULES.map((r) => r.id));
  for (let i = 1; i <= 35; i++) {
    const id = `DS-SLOP-${String(i).padStart(2, '0')}`;
    assert.ok(ruleIds.has(id), `Missing rule ${id}`);
  }
  assert.ok(ruleIds.has('DS-A11Y-01') && ruleIds.has('DS-A11Y-02') && ruleIds.has('DS-WARN-02'));
  assert.equal(SLOP_RULES.length, 38);

  const slopAllHtml = `
    <meta name="viewport" content="width=device-width, maximum-scale=1, user-scalable=no">
    <style>
      .glow-orb { filter: blur(48px); }
      .hero { min-height: 100vh; }
      .btn { font-size: 9px; width: 16px; height: 16px; overflow: hidden; outline: none; forced-color-adjust: none; }
      .kpi-value { font-size: 13px; }
      .extra-t { font-size: 15px; }
      .eyebrow { text-transform: uppercase; letter-spacing: 0.2em; }
      p { text-transform: uppercase; letter-spacing: 0.12em; }
      .banner { animation: pulse 2s infinite; }
    </style>
    <div class="card"><div class="card"><div class="card">nested</div></div></div>
    <section class="features-grid feature-card">Lightning Fast AI-Powered</section>
    <div dir="rtl"><span>192.168.0.1</span><code>abc1234</code></div>
    <span class="pill">a</span><span class="pill">b</span><span class="pill">c</span><span class="pill">d</span>
    <div class="bg-[#123456] border-slate-500 animate-bounce"><marquee>hi</marquee></div>
    <a href="#">Подробнее</a>
    <img src="x.png">
    <svg><script>alert(1)</script></svg>
    <script>el.innerHTML = userInput;</script>
  `;
  const rep = lintSource(slopAllHtml, 'wave3-dirty.html');
  const hitIds = new Set(rep.findings.map((f) => f.rule));
  for (const expected of [
    'DS-SLOP-03', 'DS-SLOP-04', 'DS-SLOP-05', 'DS-SLOP-07',
    'DS-SLOP-12', 'DS-SLOP-13', 'DS-SLOP-14', 'DS-SLOP-15',
    'DS-SLOP-21', 'DS-SLOP-22', 'DS-SLOP-23', 'DS-SLOP-24',
    'DS-SLOP-25', 'DS-SLOP-26', 'DS-SLOP-27', 'DS-SLOP-28',
    'DS-SLOP-29', 'DS-SLOP-30', 'DS-SLOP-31', 'DS-SLOP-32',
    'DS-SLOP-33', 'DS-SLOP-34', 'DS-SLOP-35',
  ]) {
    assert.ok(hitIds.has(expected), `Expected ${expected} to trigger, got: ${[...hitIds].join(', ')}`);
  }

  // Independent 8-axis rubric: only truthfulness/practicality impacted, others stay 4
  const onlyTruth = lintSource('<p>Lorem ipsum</p>', 'truth.html');
  const rTruth = computeIndependentRubric(onlyTruth.findings, { contrastPass: true });
  assert.equal(rTruth.truthfulness, 0);
  assert.equal(rTruth.accessibility, 4);
  assert.equal(rTruth.originality, 4);
  assert.equal(rTruth.practicality, 4);

  const onlyPhys = lintSource('<style>.a{margin-left:8px}.a:focus-visible{outline:2px solid var(--df-focus-ring)}</style>', 'phys.css');
  const rPhys = computeIndependentRubric(onlyPhys.findings, { contrastPass: true });
  assert.equal(rPhys.practicality, 2);
  assert.equal(rPhys.truthfulness, 4);
  assert.equal(rPhys.accessibility, 4);

  const audit = buildAuditV1Report({ sourceSha: 'abcdef1234', lintReport: onlyPhys, contrastPass: false });
  assert.equal(audit.rubric_0_4.accessibility, 1);
  assert.equal(audit.rubric_0_4.practicality, 2);
  assert.equal(audit.rubric_0_4.truthfulness, 4);
});

test('Wave 3 (T-448): safe --fix codemods are deterministic, idempotent, honor --dry-run, and reject symlinks', async () => {
  const dirtyCss = [
    '.panel {',
    '  margin-left: 8px;',
    '  padding-right: 12px;',
    '  text-align: left;',
    '  color: #151A21;',
    '  background: #FFFFFF;',
    '  transition: all 0.2s ease;',
    '}',
    '/* bidi-safe */',
    '.keep { margin-left: 4px; }',
    '',
  ].join('\n');

  const once = applySafeCodemods(dirtyCss, 'sample.css');
  assert.equal(once.changed, true);
  assert.ok(once.content.includes('margin-inline-start: 8px;'));
  assert.ok(once.content.includes('padding-inline-end: 12px;'));
  assert.ok(once.content.includes('text-align: start;'));
  assert.ok(once.content.includes('color: var(--df-text-primary);'));
  assert.ok(once.content.includes('background: var(--df-surface-panel);'));
  assert.ok(once.content.includes('transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;'));
  assert.ok(once.content.includes('.keep { margin-left: 4px; }'));

  const twice = applySafeCodemods(once.content, 'sample.css');
  assert.equal(twice.changed, false);
  assert.equal(twice.totalEdits, 0);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-fix-'));
  try {
    const file = path.join(tmpDir, 'panel.css');
    await fs.writeFile(file, dirtyCss, 'utf8');
    const dry = fixFiles([file], { dryRun: true });
    assert.equal(dry.filesChanged, 1);
    assert.equal(await fs.readFile(file, 'utf8'), dirtyCss);

    const real = fixFiles([file], { dryRun: false });
    assert.equal(real.filesChanged, 1);
    assert.equal(await fs.readFile(file, 'utf8'), once.content);

    const second = fixFiles([file], { dryRun: false });
    assert.equal(second.filesChanged, 0);

    // Generated token file must never be touched
    const tokFile = path.join(tmpDir, 'df-tokens.css');
    await fs.writeFile(tokFile, dirtyCss, 'utf8');
    const tokRes = fixFiles([tokFile], { dryRun: false });
    assert.equal(tokRes.filesChanged, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Wave 3 (T-448): visual-gate.mjs emits honest NOT_COVERED without Playwright, validates fixture & mock browser receipts', async () => {
  const evidenceSchema = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'contracts', 'design.evidence.v1.schema.json'), 'utf8'));
  const assertEvidence = (receipt) => {
    const v = validateEvidenceReceipt(receipt);
    assert.equal(v.valid, true, `Invalid receipt: ${v.errors.join(', ')}`);
    for (const k of evidenceSchema.required) assert.ok(k in receipt, `missing ${k}`);
  };

  // 1. Honest NOT_COVERED when browser absent
  const noBrowser = await runVisualGate({ url: 'http://127.0.0.1:1', matrix: 'quick', requireBrowser: false });
  assert.equal(noBrowser.overallStatus, 'NOT_COVERED');
  assert.equal(noBrowser.exitCode, 0);
  assert.equal(noBrowser.receipts.length, 3);
  noBrowser.receipts.forEach((r) => {
    assert.equal(r.capture_status, 'NOT_COVERED');
    assert.equal(r.evidence_class, 'browser_screenshot');
    assertEvidence(r);
  });

  const requiredMissing = await runVisualGate({ url: 'http://127.0.0.1:1', matrix: 'quick', requireBrowser: true });
  assert.equal(requiredMissing.overallStatus, 'NOT_COVERED');
  assert.equal(requiredMissing.exitCode, 2);

  // 2. Fixture mode emits honest single STATIC_LINT_ONLY receipt (no fake matrix PASS) & FAIL
  const goodFixture = await runVisualGate({
    fixtureHtml: '<main dir="auto"><button type="button">Save report</button></main>',
    matrix: 'quick',
    sourceRevision: 'a'.repeat(40),
  });
  assert.equal(goodFixture.overallStatus, 'STATIC_LINT_ONLY');
  assert.equal(goodFixture.visualMatrixCovered, false);
  assert.equal(goodFixture.exitCode, 0);
  assert.equal(goodFixture.receipts.length, 1);
  goodFixture.receipts.forEach((r) => {
    assert.equal(r.evidence_class, 'fixture_test');
    assert.equal(r.capture_status, 'NOT_COVERED');
    assertEvidence(r);
  });

  const badFixture = await runVisualGate({
    fixtureHtml: '<main><img src="a.png"><a href="#">Click</a></main>',
    matrix: 'quick',
  });
  assert.equal(badFixture.overallStatus, 'FAIL');
  assert.equal(badFixture.exitCode, 1);

  // 3. Injected mock browserFactory PASS & overflow FAIL
  const makeMockBrowser = (overflow) => async () => ({
    newContext: async () => ({
      newPage: async () => ({
        goto: async () => {},
        evaluate: async (fn) => {
          const src = String(fn);
          if (src.includes('scrollWidth')) return { overflow, smallTargets: [] };
          if (src.includes('activeElement')) return { reached: true, tag: 'button', outlineWidth: '2px', outlineStyle: 'solid' };
          return undefined;
        },
        keyboard: { press: async () => {} },
        screenshot: async () => Buffer.from('mock-png-bytes'),
      }),
      close: async () => {},
    }),
    close: async () => {},
  });

  const mockPass = await runVisualGate({ url: 'http://127.0.0.1:8080', matrix: 'quick', browserFactory: makeMockBrowser(false) });
  assert.equal(mockPass.overallStatus, 'PASS');
  assert.equal(mockPass.exitCode, 0);
  mockPass.receipts.forEach((r) => {
    assert.equal(r.evidence_class, 'browser_screenshot');
    assert.equal(r.capture_status, 'PASS');
    assertEvidence(r);
  });

  const mockOverflow = await runVisualGate({ url: 'http://127.0.0.1:8080', matrix: 'quick', browserFactory: makeMockBrowser(true) });
  assert.equal(mockOverflow.overallStatus, 'FAIL');
  assert.equal(mockOverflow.exitCode, 1);
  assert.equal(mockOverflow.checks[0].overflow, true);
});

test('Wave 4 (T-449): Catalog v3 (18 archetypes, 20 font pairs, CVD palettes, CSS 2026 motion) and light-dark() CSS compression', async () => {
  const archCat = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'archetypes.json'), 'utf8'));
  const fontCat = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'font-pairings.json'), 'utf8'));
  const dvCat = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'dataviz-palettes.json'), 'utf8'));
  const motionCat = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'motion-presets.json'), 'utf8'));

  assert.ok(archCat.archetypes.length >= 18, `Expected >= 18 archetypes, got ${archCat.archetypes.length}`);
  assert.ok(fontCat.pairings.length >= 20, `Expected >= 20 font pairings, got ${fontCat.pairings.length}`);
  assert.ok(fontCat.pairings.every((p) => p.cyrillicSupport === true));
  assert.ok(dvCat.palettes.length >= 7 && dvCat.palettes.every((p) => p.cvdSafe === true));
  assert.ok(motionCat.easings.some((e) => e.css.includes('linear(')));
  assert.ok(motionCat.recipes.some((r) => r.feature.includes('@starting-style')));
  assert.ok(motionCat.recipes.some((r) => r.feature.includes('interpolate-size')));
  assert.ok(motionCat.recipes.some((r) => r.feature.includes('position-anchor')));

  const built = buildTokens();
  const css = built.files['df-tokens.css'];
  assert.ok(css.includes('light-dark('), 'df-tokens.css must emit light-dark() tokens');
  assert.ok(css.includes('--df-radius-md:'), 'semantic --df-radius-md must exist');
  assert.ok(css.includes('--df-font-sans:'), 'semantic --df-font-sans must exist');
  assert.ok(css.includes('--df-surface-specular:'), '1px dark specular highlight must exist');
  assert.ok(Buffer.byteLength(css, 'utf8') < 19 * 1024, `Expected light-dark() CSS < 19 KiB, got ${Buffer.byteLength(css, 'utf8')}`);

  // All 8 targets compile without .slice(0,24) truncation
  const targets = compileAllTargets(built);
  assert.equal(Object.keys(targets).length, 8);
  const semColorCount = built.listing.tokens.filter((t) => t.layer === 'semantic' && t.type === 'color').length;
  assert.ok(semColorCount > 40);
  const dartTokensBlock = targets['df_tokens.g.dart'].split('class DfTokens')[1] || '';
  const dartFields = (dartTokensBlock.match(/^\s+final Color /gm) || []).length;
  assert.equal(dartFields, semColorCount, 'Flutter target must emit ALL semantic color tokens without truncation');
  const xamlLightColors = (targets['DfTokens.g.xaml'].split('x:Key="Dark"')[0].match(/<Color x:Key="Df/g) || []).length;
  assert.equal(xamlLightColors, semColorCount, 'XAML target must emit ALL semantic color tokens without truncation');
  assert.ok(targets['df_tokens.g.dart'].includes('dfSchemes18'));
});

test('Wave 4 (T-449): bidirectional variables-importer (fail-closed T0) and offline clean-room study mode', async () => {
  const built = buildTokens();
  const baseDoc = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'tokens', 'df.tokens.json'), 'utf8'));
  const exported = JSON.parse(compileAllTargets(built)['df-variables.dtcg.json']);

  const okImport = importVariablesToTokenDoc(exported, baseDoc);
  assert.equal(okImport.ok, true, `Round-trip import failed: ${okImport.errors.join('; ')}`);
  assert.ok(okImport.importedCount > 40);

  // Fail-closed contrast rejection when low-contrast text color is imported
  const badVars = JSON.parse(JSON.stringify(exported));
  badVars.semantic['text.primary'].$extensions['com.df.modes'].light = '#EAEAEA';
  const badImport = importVariablesToTokenDoc(badVars, baseDoc);
  assert.equal(badImport.ok, false);
  assert.ok(badImport.errors.some((e) => e.includes('CONTRAST_WCAG_FAIL')));

  // Offline clean-room study extractor
  const sampleCss = ':root { font-family: "Inter Variable", sans-serif; } .card { padding: 8px; gap: 4px; border-radius: 8px; color: #1B52BE; }';
  const studyRes = studyDesignSnapshot({ source: sampleCss, fileName: 'sample.css', projectId: 'study-demo' });
  assert.equal(studyRes.cleanRoom, true);
  assert.equal(studyRes.signals.estimatedDensity, 'compact');
  assert.ok(studyRes.signals.fontFamilies.includes('Inter Variable'));
  assert.equal(studyRes.dnaCandidate.schema_id, 'design.dna.v1');
  assert.match(studyRes.dnaCandidate.portfolio_fingerprint.vector_hash, /^[0-9a-f]{64}$/);
  // T-518 (KMI-006): study dnaCandidate includes required axes.iconography & axes.motion
  assert.ok(studyRes.dnaCandidate.axes.iconography && studyRes.dnaCandidate.axes.iconography.allow_emoji_in_ui === false);
  assert.ok(studyRes.dnaCandidate.axes.motion && studyRes.dnaCandidate.axes.motion.reduced_motion_fallback === true);
  assert.equal('accent_chroma' in studyRes.dnaCandidate.axes.color, false);
});

test('Wave 4 (T-449): Level 2 Upgrade Advisor persists decisions in control-config.json and renders Catalog v3 & modal', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-radar-'));
  try {
    const roots = { pluginRoot: CC_ROOT, dataDir: tmpDir, v2Root: REPO_ROOT, configured: true };
    const store = new ControlConfigStore({ roots });
    const mod = createDesignSystemModule();
    const ctx = { roots, store };

    const res = await mod.tools[0].handler({ action: 'set_advisor_decision', findingId: 'ds-playwright-visual-gate', decision: 'accepted' }, ctx);
    assert.equal(res.decision, 'accepted');
    const summary = await mod.getSummary(ctx);
    assert.equal(summary.data.catalogV3.archetypesCount, 18);
    assert.equal(summary.data.catalogV3.fontPairings.length, 20);
    assert.equal(summary.data.catalogV3.iconsCount, 67);
    const saved = summary.data.upgradeFindings.find((f) => f.id === 'ds-playwright-visual-gate');
    assert.equal(saved.decision, 'accepted');

    const view = getView('design-system');
    const htmlModal = view.render({
      dsSubtab: 'catalog',
      dsAdvisorModalOpen: true,
      dashboard: { summaries: { 'design-system': summary.data } },
    });
    assert.ok(htmlModal.includes('Радар модернизации'));
    assert.ok(htmlModal.includes('Да, модернизировать'));
    assert.ok(htmlModal.includes('Каталог v3: 18 архетипов'));
    assert.equal(/\sstyle=/.test(htmlModal), false, 'Catalog v3 & Advisor modal must have zero inline style=');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Wave A (T-450) P01 & P02: portfolio registry refuses corrupt/unsupported/oversized overwrites and serializes concurrent writes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-p01-'));
  try {
    const regPath = path.join(tmpDir, 'fingerprints.json');
    const sampleDna = (id) => ({
      schema_id: 'design.dna.v1',
      project_id: id,
      archetype: 'editorial-swiss',
      axes: { grid: { system: 'asymmetric-12' }, density: 'compact', typography: { display_family: 'Inter' }, color: { accent_hue: 200 }, surfaces: { elevation_model: 'tonal-plus-hairline' } },
      portfolio_fingerprint: { vector_hash: 'b'.repeat(64), max_similarity: 0.1 },
    });

    // P01a: corrupt JSON must NEVER be overwritten
    const corruptContent = '{broken-json';
    await fs.writeFile(regPath, corruptContent, 'utf8');
    assert.throws(() => registerPortfolioFingerprint(sampleDna('new-p'), regPath), /PORTFOLIO_CORRUPT_REGISTRY/);
    assert.equal(await fs.readFile(regPath, 'utf8'), corruptContent);

    // P01b: unsupported schemaVersion must NEVER be overwritten
    const futureSchema = JSON.stringify({ schemaVersion: 99, entries: [] });
    await fs.writeFile(regPath, futureSchema, 'utf8');
    assert.throws(() => registerPortfolioFingerprint(sampleDna('new-p'), regPath), /PORTFOLIO_UNSUPPORTED_SCHEMA/);
    assert.equal(await fs.readFile(regPath, 'utf8'), futureSchema);

    // P01c: oversized file (> MAX_PORTFOLIO_BYTES) must NEVER be wiped
    const oversized = JSON.stringify({ schemaVersion: 1, entries: [{ project_id: 'x', archetype: 'a' }], pad: 'я'.repeat(Math.ceil(MAX_PORTFOLIO_BYTES / 2) + 16) });
    await fs.writeFile(regPath, oversized, 'utf8');
    assert.throws(() => readPortfolioRegistryStrict(regPath), /PORTFOLIO_SIZE_LIMIT_EXCEEDED/);
    assert.throws(() => registerPortfolioFingerprint(sampleDna('new-p'), regPath), /PORTFOLIO_SIZE_LIMIT_EXCEEDED/);
    assert.equal((await fs.stat(regPath)).size, Buffer.byteLength(oversized, 'utf8'));

    // P01d: serialized payload exceeding MAX_PORTFOLIO_BYTES rejected before rename
    const nearLimitEntries = [];
    for (let i = 0; i < 2380; i++) {
      nearLimitEntries.push(sampleDna(`proj-${String(i).padStart(4, '0')}`));
    }
    const nearLimitRaw = JSON.stringify({ schemaVersion: 1, entries: nearLimitEntries });
    assert.ok(Buffer.byteLength(nearLimitRaw, 'utf8') < MAX_PORTFOLIO_BYTES);
    await fs.writeFile(regPath, nearLimitRaw, 'utf8');
    assert.throws(() => registerPortfolioFingerprint(sampleDna('overflow-проект'), regPath), /PORTFOLIO_SIZE_LIMIT_EXCEEDED/);
    assert.equal(readPortfolioRegistryStrict(regPath).entries.length, 2380);

    // P02: 10 concurrent OS child processes writing to the same registry lose 0 confirmed entries
    const concPath = path.join(tmpDir, 'concurrent.json');
    registerPortfolioFingerprint(sampleDna('seed-0'), concPath);
    const synthPath = path.join(CC_ROOT, 'design-system', 'synthesizer.mjs');
    const { spawn } = await import('node:child_process');
    const runChild = (id) => new Promise((resolve) => {
      const p = spawn(process.execPath, [synthPath, '--register', '--registry', concPath, '--project', id, '--domain', 'devtools ide'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (code) => resolve({ id, code, err }));
    });
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => runChild(`conc-${i}`)));
    const okIds = results.filter((r) => r.code === 0).map((r) => r.id);
    assert.equal(okIds.length, 10, `Some concurrent writers failed: ${JSON.stringify(results.filter((r) => r.code !== 0))}`);
    const finalIds = new Set(readPortfolioRegistryStrict(concPath).entries.map((e) => e.project_id));
    for (const id of okIds) {
      assert.ok(finalIds.has(id), `Lost confirmed concurrent registration: ${id}`);
    }
    assert.equal(finalIds.size, 11);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('T-469 portfolio lock retries Windows sharing errors and preserves a live lock', async t => {
  const io = (await import('node:fs')).default;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'sample.json');
  const lock = target + '.lock';
  const register = () => registerPortfolioFingerprint({ project_id: 'demo', archetype: 'editorial-swiss' }, target);
  const open = io.openSync;
  let tries = 0;
  let mode = 'sharing';
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  t.mock.method(io, 'openSync', (file, flags, ...rest) => {
    if (file === lock && flags === 'wx') {
      tries++;
      if (mode === 'sharing' && tries === 1 && process.platform === 'win32') fail('EPERM');
      if (mode === 'occupied' && tries === 2) {
        assert.ok(io.existsSync(lock), 'live holder lost its lock');
        fail('EACCES');
      }
    }
    return open(file, flags, ...rest);
  });
  register();
  assert.equal(tries, process.platform === 'win32' ? 2 : 1);
  const before = await fs.readFile(target);
  const write = t.mock.method(io, 'writeSync', () => fail('EPERM'));
  try { assert.throws(register, /EPERM/); } finally { write.mock.restore(); }
  assert.equal(io.existsSync(lock), false);
  assert.deepEqual(await fs.readFile(target), before);
  const owner = JSON.stringify({ pid: process.pid, createdAtMs: Date.now() - 60000 });
  await fs.writeFile(lock, owner, { flag: 'wx' });
  mode = 'occupied';
  tries = 0;
  assert.throws(register, /EACCES/);
  assert.equal(await fs.readFile(lock, 'utf8'), owner);
  assert.deepEqual(await fs.readFile(target), before);
});

test('T-469 import isolates composite values in both directions and preserves flat/nested parity', async () => {
  const base = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system/tokens/df.tokens.json'), 'utf8'));
  const original = structuredClone(base);
  const size = { $type: 'dimension', $value: { value: 4, unit: 'px' } };
  const flat = importVariablesToTokenDoc({ 'sample.gap': size }, base);
  const nested = importVariablesToTokenDoc({ semantic: { sample: { gap: size } } }, base);
  assert.equal(flat.ok, true);
  assert.deepEqual(flat.importedKeys, ['sample.gap']);
  assert.deepEqual(flat.mergedDoc, nested.mergedDoc);
  size.$value.value = 8;
  assert.equal(flat.mergedDoc.semantic.sample.gap.$value.value, 4);
  flat.mergedDoc.semantic.sample.gap.$value.value = 12;
  assert.equal(size.$value.value, 8);
  assert.equal(nested.mergedDoc.semantic.sample.gap.$value.value, 4);
  assert.deepEqual(base, original);
});

test('T-469 import rejects invalid, ambiguous and conflicting paths before applying changes', async () => {
  const base = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system/tokens/df.tokens.json'), 'utf8'));
  const original = structuredClone(base);
  const item = { $type: 'number', $value: 2 };
  for (const doc of [
    [], { semantic: [] }, { semantic: null }, { 'sample..gap': item }, { '.gap': item },
    { 'sample.gap': item, sample: { gap: item } }, { sample: item, 'sample.gap': item },
    { 'sample.gap': item, sample: item }, { text: item }, { 'text.primary.size': item },
    { 'sample.constructor': item }, { prototype: { gap: item } },
    { sample: { $value: '#123456', $extensions: { 'com.df.modes': { constructor: '#123456' } } } },
  ]) {
    assert.throws(() => importVariablesToTokenDoc(doc, base), /VARIABLES_IMPORT_/);
    assert.deepEqual(base, original);
  }
});

test('T-469 preview reports actual writes by theme, skipped tokens and semantic replacements without writing', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-preview-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'input.json');
  const out = path.join(dir, 'kept.json');
  const base = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system/tokens/df.tokens.json'), 'utf8'));
  const themes = base.$extensions['com.df.design'].themes;
  const color = JSON.parse(compileAllTargets(buildTokens())['df-variables.dtcg.json']).semantic['text.primary'].$value;
  themes.light['text.primary'] = color;
  const basePath = path.join(dir, 'base.json');
  await fs.writeFile(basePath, JSON.stringify(base));
  const doc = {
    'text.primary': { $type: 'color', $value: color, $extensions: { 'com.df.modes': { light: color } } },
    'demo.new': { $value: '#AABBCC' },
    invalid: { $value: 'not-a-color' },
    gap: { $type: 'dimension', $value: { unit: 'px', value: 4 } },
  };
  await fs.writeFile(input, JSON.stringify(doc));
  await fs.writeFile(out, 'kept');
  const run = (...args) => spawnSync(process.execPath, [
    path.join(CC_ROOT, 'design-system/variables-importer.mjs'), '--in', input, '--base', basePath, '--out', out, '--json', ...args,
  ], { encoding: 'utf8', timeout: 15000 });
  const plain = JSON.parse(run('--dry-run').stdout);
  assert.equal(Object.hasOwn(plain, 'preview'), false);
  const child = run('--preview-changes');
  assert.equal(child.status, 0);
  assert.equal(await fs.readFile(out, 'utf8'), 'kept');
  const { preview, ...rest } = JSON.parse(child.stdout);
  assert.deepEqual(rest, plain);
  assert.deepEqual(preview.skipped, ['invalid']);
  assert.deepEqual(preview.themes.filter(row => row.key === 'text.primary'), [
    { theme: 'light', key: 'text.primary', status: 'unchanged', before: color, after: color },
  ]);
  assert.equal(preview.themes.filter(row => row.status === 'added').length, 3);
  assert.equal(preview.semantic.find(row => row.key === 'text.primary').status, 'changed');
  assert.deepEqual(preview.semantic.find(row => row.key === 'gap').after.$value, doc.gap.$value);
  doc['text.primary'].$extensions['com.df.modes'].light = '#EAEAEA';
  await fs.writeFile(input, JSON.stringify(doc));
  const rejected = run('--preview-changes');
  assert.equal(rejected.status, 1);
  const changed = JSON.parse(rejected.stdout).preview.themes[0];
  assert.equal(changed.status, 'changed');
  assert.equal(changed.after, '#EAEAEA');
  assert.equal(await fs.readFile(out, 'utf8'), 'kept');
});

test('T-455: Linter subtab exposes --fix autofix action (read-only codemods) and 8-axis 0..4 rubric', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-fix-ui-'));
  try {
    const roots = { pluginRoot: CC_ROOT, dataDir: tmpDir, v2Root: REPO_ROOT, configured: true };
    const store = new ControlConfigStore({ roots });
    const mod = createDesignSystemModule();
    const ctx = { roots, store };

    const slopSnippet = '<style>.box { color: #151A21; background: #FFFFFF; margin-left: 12px; transition: all .2s; }</style><div class="box">🚀 Lorem ipsum $1,234/mo</div>';
    const lintRes = await mod.tools[0].handler({ action: 'lint_snippet', snippet: slopSnippet }, ctx);
    assert.ok(lintRes.report.rubric && Object.keys(lintRes.report.rubric).length === 8);
    for (const v of Object.values(lintRes.report.rubric)) {
      assert.ok(Number.isInteger(v) && v >= 0 && v <= 4);
    }
    assert.equal(lintRes.report.rubric.truthfulness, 0);

    const fixRes = await mod.tools[0].handler({ action: 'fix_snippet', snippet: slopSnippet }, ctx);
    assert.equal(fixRes.fixed.changed, true);
    assert.ok(fixRes.fixed.totalEdits >= 3);
    assert.ok(fixRes.fixed.content.includes('margin-inline-start: 12px'));
    assert.ok(fixRes.fixed.content.includes('var(--df-'));
    assert.equal(/transition\s*:\s*all\b/i.test(fixRes.fixed.content), false);
    assert.ok(fixRes.report.rubric && Object.keys(fixRes.report.rubric).length === 8);

    // Idempotent on repeat
    const fixAgain = await mod.tools[0].handler({ action: 'fix_snippet', snippet: fixRes.fixed.content }, ctx);
    assert.equal(fixAgain.fixed.changed, false);
    assert.equal(fixAgain.fixed.totalEdits, 0);

    // Verified read-only in MCP server (no write token or confirmation required)
    const mcpCtx = createControlCenterContext(roots);
    const mcpServer = createControlCenterMcpServer(mcpCtx, { callerAudience: 'app' });
    const callHandler = mcpServer._requestHandlers.get('tools/call');
    assert.ok(callHandler);
    const roRes = await callHandler({
      method: 'tools/call',
      params: { name: 'app_design_system_action', arguments: { action: 'fix_snippet', snippet: slopSnippet } },
    });
    assert.equal(Boolean(roRes?.isError), false);
    assert.ok(roRes.structuredContent.fixed.totalEdits >= 3);

    // View renders --fix button, 8 Russian rubric axes, applied fix summary, zero inline styles
    const view = getView('design-system');
    const html = view.render({
      dsSubtab: 'linter',
      dsLintSnippet: fixRes.fixed.content,
      dsFixResult: fixRes.fixed,
      dsLintResult: fixRes.report,
      dashboard: { summaries: { 'design-system': (await mod.getSummary(ctx)).data } },
    });
    assert.ok(html.includes('Авто-исправить (--fix)'));
    assert.ok(html.includes('data-action="ds-fix-lint"'));
    assert.ok(html.includes('ds-rubric-grid'));
    for (const label of ['Специфичность', 'Иерархия', 'Консистентность', 'Оригинальность', 'Крафт', 'Доступность (A11y)', 'Честность', 'Практичность']) {
      assert.ok(html.includes(label), `Missing rubric axis label: ${label}`);
    }
    assert.ok(html.includes('/4'));
    assert.ok(html.includes('Авто-исправление (--fix): применено'));
    assert.equal(/\sstyle=/.test(html), false, 'Linter subtab must have zero inline style= attributes');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('T-468 registry checks the published findingId pattern before dispatch', async () => {
  const { ModuleRegistry, validateToolArgs } = await import('../src/modules/registry.mjs');
  const mod = createDesignSystemModule();
  const tool = mod.tools[0];
  let calls = 0;
  const registry = new ModuleRegistry([{ ...mod, tools: [{ ...tool, handler: () => ++calls }] }]);
  const args = findingId => ({ action: 'set_advisor_decision', decision: 'accepted', findingId });
  for (const id of ['ab', 'A_9.z-', 'x'.repeat(64)]) {
    assert.deepEqual(validateToolArgs(tool.name, tool.inputSchema, args(id)), args(id));
  }
  for (const id of ['', 'x', 'x'.repeat(65), ' a', 'a ', 'aa ', 'a b', 'аа', 'a\nb', 'ab\n', 'ab\r', 'ab\u2028', 'ab\u200b']) {
    await assert.rejects(registry.invokeTool(tool.name, args(id)), /INVALID_TOOL_ARGS:.*:findingId /);
    await assert.rejects(tool.handler(args(id), { store: {} }), /INVALID_ADVISOR_FINDING_ID/);
  }
  assert.equal(calls, 0);
});

test('T-468 nested patterns use Unicode search semantics and malformed schemas cannot partially register', async () => {
  const { ModuleRegistry, validateToolArgs } = await import('../src/modules/registry.mjs');
  const item = { type: 'string', pattern: '\\p{Letter}\\d', minLength: 2, maxLength: 8 };
  const schema = { type: 'object', properties: { tags: { type: 'array', maxItems: 2, items: item } } };
  const check = tags => validateToolArgs('sample', schema, { tags });
  assert.deepEqual(check(['-Я2-', 'A3']).tags, ['-Я2-', 'A3']);
  assert.throws(() => check(['A3', '12']), /tags\[1\] does not match pattern/);
  assert.throws(() => check(['A']), /minLength/);
  assert.throws(() => check(['A12345678']), /maxLength/);
  assert.throws(() => check(['A2', 'A3', 'A4']), /maxItems/);
  for (const pattern of ['[', null, 42]) {
    item.pattern = pattern;
    assert.throws(() => check(['A2']), /INVALID_TOOL_SCHEMA:sample/);
    const registry = new ModuleRegistry();
    const first = { name: 'first', handler() {} };
    const second = { name: 'second', inputSchema: schema, handler() {} };
    assert.throws(() => registry.register({ id: 'test', tools: [first, second] }), /INVALID_TOOL_SCHEMA:second/);
    assert.deepEqual(registry.listTools(), []);
    assert.equal(registry.hasTool('first'), false);
    registry.register({ id: 'test', tools: [first] });
  }
});

test('T-468 failed registration leaves the existing catalog intact and permits a corrected retry', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const tool = name => ({ name, authPolicy: 'public-read', handler: () => name });
  for (const [last, error] of [
    [tool('existing'), /DUPLICATE_TOOL_NAME:existing/],
    [tool('first'), /DUPLICATE_TOOL_NAME:first/],
    [{ name: 'broken' }, /INVALID_TOOL_IN_MODULE:next/],
    [{ get name() { throw new Error('metadata'); } }, /metadata/],
    [{ ...tool('second'), get title() { throw new Error('title'); } }, /title/],
  ]) {
    const registry = new ModuleRegistry([{ id: 'original', tools: [tool('existing')] }]);
    const before = registry.listTools();
    assert.throws(() => registry.register({ id: 'next', tools: [tool('first'), last] }), error);
    assert.deepEqual(registry.listTools(), before);
    assert.equal(registry.hasTool('first'), false);
    assert.equal(registry.hasTool('second'), false);
    assert.equal(registry.modules.length, 1);
    assert.equal(await registry.invokeTool('existing'), 'existing');
    registry.register({ id: 'next', tools: [tool('first'), tool('second')] });
    assert.deepEqual(registry.listTools().map(t => t.name), ['existing', 'first', 'second']);
    assert.equal(await registry.invokeTool('second'), 'second');
  }
});

test('T-549: all 30/30 UI views in ds:audit pass DF Design Engine v3.0 at 10.0/10 PREMIUM', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'package.json'), 'utf8'));
  const script = String(pkg.scripts?.['ds:audit'] || '');
  const viewPaths = /--scan\s+src\/ui\b/.test(script)
    ? (await fs.readdir(path.join(CC_ROOT, 'src', 'ui', 'views'))).filter((n) => n.endsWith('.mjs')).sort().map((n) => `src/ui/views/${n}`)
    : script.split(/\s+/).filter((tok) => tok.startsWith('src/ui/views/') && tok.endsWith('.mjs'));
  assert.ok(viewPaths.length >= 30, `Expected >= 30 views in ds:audit, got ${viewPaths.length}`);
  const { lintFiles } = await import('../design-system/validate.mjs');
  const report = lintFiles(viewPaths.map((rel) => path.join(CC_ROOT, rel)));
  assert.equal(report.pass, true, `ds:audit failed: ${JSON.stringify(report.findings)}`);
  assert.equal(report.blockerCount, 0, `unexpected blockers: ${JSON.stringify(report.findings)}`);
  assert.equal(report.findings.length, 0, `unexpected findings: ${JSON.stringify(report.findings)}`);
  assert.equal(report.score, 10);
  assert.equal(report.verdict, 'PREMIUM');
});

test('T-556: checkCssTokenReferences enforces --df token integrity in src/ui/styles.css', async () => {
  const stylesCss = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'styles.css'), 'utf8');
  const tokensCss = await fs.readFile(path.join(CC_ROOT, 'design-system', 'dist', 'df-tokens.css'), 'utf8');
  const real = checkCssTokenReferences(stylesCss, tokensCss);
  assert.deepEqual(real, { ok: true, missingTokens: [] });

  const synthetic = checkCssTokenReferences('.x { color: var(--df-nonexistent-token); }', tokensCss);
  assert.equal(synthetic.ok, false);
  assert.ok(synthetic.missingTokens.includes('--df-nonexistent-token'));
});

test('T-585: design-system CLI isEntrypoint guards verify argv[1] basename for esbuild bundles', async () => {
  const dsDir = path.join(CC_ROOT, 'design-system');
  const entries = (await fs.readdir(dsDir)).filter((name) => name.endsWith('.mjs')).sort();
  let guardedCount = 0;
  for (const name of entries) {
    const src = await fs.readFile(path.join(dsDir, name), 'utf8');
    if (!src.includes('isEntrypoint') || !src.includes('process.argv[1]')) continue;
    guardedCount += 1;
    const expected = `path.basename(process.argv[1]).toLowerCase() === '${name.toLowerCase()}'`;
    assert.ok(src.includes(expected), `${name} must guard isEntrypoint with ${expected}`);
  }
  assert.ok(guardedCount >= 10, `Expected >= 10 guarded design-system CLI modules, got ${guardedCount}`);
});
