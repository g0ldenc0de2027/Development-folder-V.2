/**
 * T-490 — Strict regression audit for Design Engine hardening (DS-02..05, DS-P2-1..6).
 * Node >= 22 ESM (`node --test`), zero external dependencies.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { applySafeCodemods, fixFiles } from '../design-system/codemods.mjs';
import {
  compositeOver,
  linearToSrgbChannel,
  oklchToLinearSrgb,
  oklchToSrgb,
  oklchToSrgbGamutMapped,
  parseColorRgba,
  srgbToHex,
} from '../design-system/color-math.mjs';
import { createComboboxMachine } from '../design-system/fsm.mjs';
import { buildTokensFromDoc } from '../design-system/generate.mjs';
import { computeIndependentRubric } from '../design-system/rules-slop.mjs';
import { getComponentPackage } from '../design-system/registry-templates.mjs';
import { studyPath } from '../design-system/study.mjs';
import {
  TARGET_FILENAMES,
  compileAllTargets,
  compileCompose,
  compileFlutter,
  compileSwiftUI,
  compileVariablesDtcg,
  compileXaml,
} from '../design-system/targets.mjs';
import { validateUiSpec } from '../design-system/uispec-validator.mjs';
import { lintSource } from '../design-system/validate.mjs';
import { runVisualGate } from '../design-system/visual-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESIGN_SYSTEM_DIR = path.join(HERE, '..', 'design-system');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Remove a scratch tree without ever following symlinks / junctions. */
function removeTreeSafely(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isSymbolicLink() || (entry.isDirectory() && fs.lstatSync(target).isSymbolicLink())) {
      fs.unlinkSync(target);
    } else if (entry.isDirectory()) {
      removeTreeSafely(target);
    } else {
      fs.unlinkSync(target);
    }
  }
  fs.rmdirSync(dir);
}

function registerTempCleanup(t, dirs) {
  t.after(() => {
    for (const dir of dirs) removeTreeSafely(dir);
  });
}

// ---------------------------------------------------------------------------
// DS-02: safe codemods (selectors/strings/priority/idempotence) + symlink guard
// ---------------------------------------------------------------------------

test('DS-02: applySafeCodemods preserves selector/string hex, expands transition without duplicating !important, and is idempotent', () => {
  const source = '.app:has(#fff) { content: "#FFFFFF"; transition: all 0.2s ease !important; }';
  const first = applySafeCodemods(source, 'a.css');
  assert.equal(first.changed, true, 'expected transition codemod to apply');
  assert.ok(first.content.includes(':has(#fff)'), `selector verbatim lost: ${first.content}`);
  assert.ok(first.content.includes('content: "#FFFFFF"'), `string literal verbatim lost: ${first.content}`);
  assert.match(
    first.content,
    /transition:\s*background-color 0\.2s ease,\s*border-color 0\.2s ease,\s*color 0\.2s ease\s*!important\s*;/,
    `unexpected expanded transition: ${first.content}`,
  );
  assert.equal((first.content.match(/!important/g) || []).length, 1, '!important must appear exactly once');
  assert.doesNotMatch(first.content, /!important\s*!important/);

  const second = applySafeCodemods(first.content, 'a.css');
  assert.equal(second.changed, false, `second pass must be idempotent: ${second.content}`);
  assert.equal(second.content, first.content);
});

test('DS-02: fixFiles rejects a symlink target and a symlink/junction parent directory', (t) => {
  const tmp = makeTempDir('t490-ds02-');
  registerTempCleanup(t, [tmp]);
  const outsideDir = path.join(tmp, 'outside');
  const workDir = path.join(tmp, 'work');
  fs.mkdirSync(outsideDir);
  fs.mkdirSync(workDir);
  const outsideCss = path.join(outsideDir, 'a.css');
  fs.writeFileSync(outsideCss, '.a { margin-left: 8px; }\n', 'utf8');

  const linkDir = path.join(workDir, 'linked');
  try {
    // Windows junctions (directory reparse points) can usually be created unprivileged.
    fs.symlinkSync(outsideDir, linkDir, 'junction');
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') {
      // reason: host OS denied unprivileged symlink/junction creation
      t.skip(`OS denied creating symlink/junction without privilege (${err.code})`);
      return;
    }
    throw err;
  }

  assert.throws(
    () => fixFiles([path.join(linkDir, 'a.css')], { dryRun: true }),
    /SYMLINK_REJECTED/,
    'parent-directory symlink/junction must be rejected',
  );
  assert.throws(
    () => fixFiles([linkDir], { dryRun: true }),
    /SYMLINK_REJECTED/,
    'symlink/junction directory itself must be rejected',
  );

  const fileLink = path.join(workDir, 'link.css');
  let fileLinkCreated = false;
  try {
    fs.symlinkSync(outsideCss, fileLink, 'file');
    fileLinkCreated = true;
  } catch (err) {
    if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
  }
  if (fileLinkCreated) {
    assert.throws(
      () => fixFiles([fileLink], { dryRun: true }),
      /SYMLINK_REJECTED/,
      'file symlink must be rejected',
    );
  }
});

// ---------------------------------------------------------------------------
// DS-03: linear DS-SLOP-23/24 scanning (no cubic ReDoS)
// ---------------------------------------------------------------------------

test('DS-03: lintSource handles 480+ repeated eyebrow classes in < 150ms without ReDoS', () => {
  const source = '<div class="' + 'eyebrow '.repeat(480) + 'uppercase tracking-wide">x</div>';
  const start = performance.now();
  const report = lintSource(source, 'a.html');
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 150, `lintSource took ${elapsed.toFixed(1)}ms (limit 150ms)`);
  assert.ok(Array.isArray(report.findings));
  assert.ok(
    report.findings.some((f) => f.rule === 'DS-SLOP-23'),
    'eyebrow spam detection must remain functional after linearization',
  );
});

// ---------------------------------------------------------------------------
// DS-04: honest studyPath coverage (NOT_COVERED + real per-file findings)
// ---------------------------------------------------------------------------

test('DS-04: studyPath on an empty directory returns NOT_COVERED with null score', (t) => {
  const emptyDir = makeTempDir('t490-ds04-empty-');
  registerTempCleanup(t, [emptyDir]);
  const report = studyPath(emptyDir);
  assert.equal(report.status, 'NOT_COVERED');
  assert.equal(report.antiSlopAudit.score, null);
  assert.equal(report.antiSlopAudit.verdict, 'NOT_COVERED');
  assert.equal(report.filesAnalyzed, 0);
  assert.ok(Array.isArray(report.perFile));
  assert.equal(report.perFile.length, 0);
});

test('DS-04: studyPath on dirty CSS + HTML analyzes every file and reports real findings', (t) => {
  const dir = makeTempDir('t490-ds04-dirty-');
  registerTempCleanup(t, [dir]);
  fs.writeFileSync(
    path.join(dir, 'theme.css'),
    ':root { color: #ff00aa; margin-left: 12px; }\n.btn { outline: none; text-align: left; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<div class="eyebrow uppercase tracking-wide">x</div><p style="color:#123456">lorem ipsum</p>\n',
    'utf8',
  );
  const report = studyPath(dir);
  assert.ok(report.antiSlopAudit.score < 10, `expected real penalty, got ${report.antiSlopAudit.score}`);
  assert.ok(report.filesAnalyzed >= 2, `expected >= 2 files, got ${report.filesAnalyzed}`);
  assert.ok(Array.isArray(report.perFile), 'perFile must be an array');
  assert.equal(report.perFile.length, report.filesAnalyzed);
  assert.ok(report.perFile.every((entry) => typeof entry.file === 'string' && Number.isFinite(entry.score)));
  assert.ok(report.antiSlopAudit.findingIds.length > 0, 'expected real finding IDs');
});

// ---------------------------------------------------------------------------
// DS-05: all 28 .ts templates have no impossible state comparisons (TS2367)
// ---------------------------------------------------------------------------

test('DS-05: all 28 registry .ts templates avoid impossible state === "disabled"/"loading" checks', () => {
  const registry = JSON.parse(fs.readFileSync(path.join(DESIGN_SYSTEM_DIR, 'registry.json'), 'utf8'));
  assert.equal(registry.components.length, 28, 'registry must contain 28 components');
  let tsTemplates = 0;
  for (const comp of registry.components) {
    const pkg = getComponentPackage(comp.id, { includeFsm: false, includeIcons: false });
    const tsFile = pkg.files.find((f) => f.kind === 'component-ts' && f.path.endsWith('.ts'));
    assert.ok(tsFile, `missing .ts template for ${comp.id}`);
    tsTemplates++;
    const states = Array.isArray(comp.supported_states) && comp.supported_states.length
      ? comp.supported_states
      : ['default'];
    const comparisons = [...tsFile.content.matchAll(/state\s*===\s*["']([^"']+)["']/g)].map((m) => m[1]);
    for (const compared of comparisons) {
      assert.ok(
        states.includes(compared),
        `${comp.id}: impossible state comparison state === "${compared}" (supported: ${states.join(', ')})`,
      );
    }
    if (!states.includes('disabled')) {
      assert.doesNotMatch(tsFile.content, /state\s*===\s*["']disabled["']/);
    }
    if (!states.includes('loading')) {
      assert.doesNotMatch(tsFile.content, /state\s*===\s*["']loading["']/);
    }
  }
  assert.equal(tsTemplates, 28);
});

// ---------------------------------------------------------------------------
// DS-P2-1: bidi-safe suppression, selector-safe color detection, finite rubric
// ---------------------------------------------------------------------------

test('DS-P2-1: /* bidi-safe */ on preceding line and inline suppresses DS-SLOP-10', () => {
  const preceding =
    '.rtl-a {\n  /* bidi-safe */\n  margin-left: 8px;\n  /* bidi-safe */\n  text-align: left;\n}\n';
  const inline =
    '.rtl-b { margin-left: 8px; /* bidi-safe */ }\n.rtl-c { text-align: left; /* bidi-safe */ }\n';
  for (const [label, css] of [['preceding-line', preceding], ['inline', inline]]) {
    const report = lintSource(css, 'a.css');
    assert.ok(
      !report.findings.some((f) => f.rule === 'DS-SLOP-10'),
      `${label} bidi-safe must suppress DS-SLOP-10, got: ${JSON.stringify(report.findings.map((f) => f.rule))}`,
    );
  }
  const unsafe = '.rtl-c { margin-left: 8px; }\n';
  assert.ok(
    lintSource(unsafe, 'a.css').findings.some((f) => f.rule === 'DS-SLOP-10'),
    'physical CSS without bidi-safe must still be flagged',
  );
});

test('DS-P2-1: #add-btn selector does not trigger DS-SLOP-01, while rgb()/hsl() literals do', () => {
  const selectorOnly = lintSource('#add-btn { color: var(--df-text-primary); }', 'a.css');
  assert.ok(
    !selectorOnly.findings.some((f) => f.rule === 'DS-SLOP-01'),
    `#add-btn selector caused false DS-SLOP-01 blocker: ${JSON.stringify(selectorOnly.findings)}`,
  );

  const colorLiterals = lintSource('.x { color: rgb(12, 34, 56); background: hsl(210, 50%, 50%); }', 'a.css');
  assert.ok(
    colorLiterals.findings.some((f) => f.rule === 'DS-SLOP-01'),
    'rgb()/hsl() hardcoded color literals must trigger DS-SLOP-01',
  );
});

test('DS-P2-1: computeIndependentRubric([]) returns finite numeric scores in [0, 4]', () => {
  const rubric = computeIndependentRubric([]);
  const values = Object.values(rubric);
  assert.ok(values.length >= 8, 'rubric must cover all 8 axes');
  for (const value of values) {
    assert.equal(typeof value, 'number');
    assert.ok(Number.isFinite(value), `non-finite rubric value: ${value}`);
    assert.ok(value >= 0 && value <= 4, `rubric value out of [0, 4]: ${value}`);
  }
});

// ---------------------------------------------------------------------------
// DS-P2-2: targets.mjs oklch/#RRGGBBAA conversion, SwiftUI commas, 4th theme
// ---------------------------------------------------------------------------

test('DS-P2-2: targets convert oklch()/#RRGGBBAA without collapsing to #000000 and emit comma-free SwiftUI', () => {
  // Verified exports of ../design-system/targets.mjs:
  // TARGET_FILENAMES, compileTarget, compileAllTargets, compileTailwindV4, compileTypeScript,
  // compileFlutter, compileXaml, compileSwiftUI, compileCompose, compileCliTheme, compileVariablesDtcg.
  assert.equal(Object.keys(TARGET_FILENAMES).length, 8);
  const built = {
    catalog: {
      static: {
        'primitive.radius.sm': { cssVar: '--df-p-radius-sm', value: '4px' },
        'primitive.radius.md': { cssVar: '--df-p-radius-md', value: '8px' },
        'primitive.radius.lg': { cssVar: '--df-p-radius-lg', value: '12px' },
        'primitive.space.2': { cssVar: '--df-p-space-2', value: '8px' },
        'primitive.space.3': { cssVar: '--df-p-space-3', value: '12px' },
        'primitive.space.4': { cssVar: '--df-p-space-4', value: '16px' },
      },
      semantic: {
        'semantic.motion.duration.fast': { values: { light: '150ms', dark: '150ms' } },
        'semantic.motion.duration.normal': { values: { light: '220ms', dark: '220ms' } },
        'semantic.type.body.size': { values: { light: '14px', dark: '14px' } },
        'semantic.type.title.size': { values: { light: '20px', dark: '20px' } },
        'semantic.action.primary.bg.default': { values: { light: 'oklch(0.62 0.18 250)', dark: '#1B52BE80' } },
        'semantic.status.success.text': { values: { light: '#1B52BE80', dark: 'oklch(0.62 0.18 250)' } },
        'semantic.status.warning.text': { values: { light: '#D97706', dark: '#D97706' } },
        'semantic.status.danger.text': { values: { light: '#DC2626', dark: '#DC2626' } },
        'semantic.text.secondary': { values: { light: '#475569', dark: '#475569' } },
      },
    },
    themes18: { schemes: [] },
    listing: {
      tokens: [
        {
          id: 'semantic.action.primary.bg.default',
          cssVar: '--df-action-primary-bg-default',
          layer: 'semantic',
          type: 'color',
          themes: { light: 'oklch(0.62 0.18 250)', dark: '#1B52BE80' },
        },
        {
          id: 'semantic.surface.panel',
          cssVar: '--df-surface-panel',
          layer: 'semantic',
          type: 'color',
          themes: { light: '#1B52BE80', dark: 'oklch(0.62 0.18 250)' },
        },
      ],
    },
    files: { 'df-tokens.css': ':root { color-scheme: light dark; }' },
  };

  const all = compileAllTargets(built);
  assert.equal(Object.keys(all).length, 8);
  for (const [name, content] of Object.entries(all)) {
    assert.ok(typeof content === 'string' && content.length > 0, `empty compiled target ${name}`);
  }

  const flutter = compileFlutter(built);
  assert.ok(flutter.includes('Color(0x801B52BE)'), '8-hex #RRGGBBAA alpha must survive Flutter conversion');
  assert.doesNotMatch(flutter, /actionPrimaryBgDefault: Color\(0xFF000000\)/);
  assert.doesNotMatch(flutter, /surfacePanel: Color\(0xFF000000\)/);

  const xaml = compileXaml(built);
  assert.ok(xaml.includes('#801B52BE'), '8-hex #RRGGBBAA alpha must survive XAML conversion');
  assert.doesNotMatch(xaml, /DfActionPrimaryBgDefault">#FF000000</);
  assert.doesNotMatch(xaml, /DfSurfacePanel">#FF000000</);

  const swift = compileSwiftUI(built);
  assert.ok(swift.includes('opacity: 0.5020'), '8-hex alpha must survive SwiftUI conversion');
  assert.doesNotMatch(swift, /Color\(red: 0\.0000, green: 0\.0000, blue: 0\.0000/);
  assert.doesNotMatch(swift, /,\s*\)/, 'SwiftUI output must not contain trailing comma before )');
  assert.doesNotMatch(swift, /,\s*\}/, 'SwiftUI output must not contain trailing comma before }');

  const compose = compileCompose(built);
  assert.ok(compose.includes('Color(0x801B52BE)'), '8-hex alpha must survive Compose conversion');
  assert.doesNotMatch(compose, /Color\(0xFF000000\)/);

  const variables = JSON.parse(compileVariablesDtcg(built));
  assert.equal(variables.semantic['action.primary.bg.default'].$value, 'oklch(0.62 0.18 250)');
});

test('DS-P2-2: 4th custom theme is preserved outside light-dark() and compiles cleanly', () => {
  const raw = JSON.parse(
    fs.readFileSync(path.join(DESIGN_SYSTEM_DIR, 'tokens', 'df.tokens.json'), 'utf8'),
  );
  raw.$extensions['com.df.design'].themes['custom-4'] = {
    'chart.1': 'oklch(0.62 0.18 250)',
    'chart.2': '#1B52BE80',
  };
  const built = buildTokensFromDoc(raw);
  assert.deepEqual(built.errors, [], `custom theme caused token errors: ${built.errors.join('; ')}`);
  assert.ok(built.catalog.themes.includes('custom-4'), '4th custom theme must be registered in catalog');
  const css = built.files['df-tokens.css'];
  assert.ok(css.includes('[data-df-theme="custom-4"]'), '4th custom theme must have its own CSS block');
  const blockStart = css.indexOf('[data-df-theme="custom-4"]');
  const block = css.slice(blockStart, css.indexOf('\n}', blockStart));
  assert.match(block, /--df-chart-1:\s*(?!#000000\b|transparent\b)\S+/, 'custom theme oklch override must be preserved');
  assert.match(block, /--df-chart-2:\s*(?!#000000\b|transparent\b)\S+/, 'custom theme 8-hex override must be preserved');
  const listingFor = (id) => built.listing.tokens.find((t) => t.id === id);
  assert.equal(listingFor('semantic.chart.1').themes['custom-4'], 'oklch(0.62 0.18 250)');
  assert.equal(listingFor('semantic.chart.2').themes['custom-4'], '#1B52BE80');
  const all = compileAllTargets(built);
  assert.ok(all['DfTokens.swift'].includes('public static let highContrast'), 'SwiftUI presets preserved');
  assert.ok(!/,\s*\)/.test(all['DfTokens.swift']), 'SwiftUI output must not contain trailing comma before )');
  assert.ok(!all['df_tokens.g.dart'].includes('Color(0xFF000000)'), 'no black collapse in Flutter output');
});

// ---------------------------------------------------------------------------
// DS-P2-3: color-math.mjs finite validation and RGB clamping
// ---------------------------------------------------------------------------

test('DS-P2-3: color-math rejects NaN/Infinity with RangeError/TypeError and clamps RGB to [0, 255]', () => {
  assert.throws(() => linearToSrgbChannel(NaN), RangeError);
  assert.throws(() => linearToSrgbChannel(Infinity), RangeError);
  assert.throws(() => oklchToLinearSrgb(NaN, 0.1, 250), RangeError);
  assert.throws(() => oklchToLinearSrgb(0.6, Infinity, 250), RangeError);
  assert.throws(() => oklchToSrgb(NaN, 0.1, 250), RangeError);
  assert.throws(() => oklchToSrgbGamutMapped(0.6, NaN, 250), RangeError);
  assert.throws(() => srgbToHex([NaN, 0, 0]), RangeError);
  assert.throws(() => srgbToHex([Infinity, 0, 0]), RangeError);
  assert.throws(() => srgbToHex(null), TypeError);
  assert.throws(() => compositeOver([NaN, 0, 0, 1], '#FFFFFF'), RangeError);
  assert.throws(() => compositeOver('#FFFFFF', [Infinity, 0, 0]), RangeError);

  assert.deepEqual(parseColorRgba('rgb(300, -20, 128)'), [255, 0, 128, 1]);
  assert.deepEqual(parseColorRgba('rgba(999, -50, 10, 2)'), [255, 0, 10, 1]);
  assert.deepEqual(compositeOver([300, -20, 128], '#000000'), [255, 0, 128]);
  assert.equal(srgbToHex([300 / 255, -20 / 255, 128 / 255]), '#FF0080');
  assert.doesNotMatch(srgbToHex([300 / 255, -20 / 255, 128 / 255]), /NAN/i);
});

// ---------------------------------------------------------------------------
// DS-P2-4: combobox FSM clamps/resets highlightedIndex on option changes
// ---------------------------------------------------------------------------

test('DS-P2-4: combobox clamps/resets highlightedIndex when options shrink or become empty', () => {
  const items = [
    { id: 'a', label: 'Alpha' },
    { id: 'b', label: 'Beta' },
    { id: 'c', label: 'Gamma' },
    { id: 'd', label: 'Delta' },
    { id: 'e', label: 'Epsilon' },
  ];
  const machine = createComboboxMachine({ items });
  machine.send({ type: 'OPEN' });
  for (let i = 0; i < 4; i++) machine.send({ type: 'ARROW_DOWN' });
  assert.equal(machine.getState().highlightedIndex, 4);

  // Shrink the shared options list, then trigger a state transition.
  items.length = 2;
  let shrunk = machine.send({ type: 'OPEN' });
  for (const type of ['SET_OPTIONS', 'SET_ITEMS', 'OPTIONS_CHANGED']) {
    if (shrunk.highlightedIndex < items.length) break;
    shrunk = machine.send({ type, options: items.slice(), items: items.slice() });
  }
  assert.ok(
    shrunk.highlightedIndex < items.length,
    `highlightedIndex ${shrunk.highlightedIndex} must be clamped to < ${items.length}`,
  );
  assert.ok(shrunk.highlightedIndex >= -1);

  items.length = 0;
  let emptied = machine.send({ type: 'OPEN' });
  for (const type of ['SET_OPTIONS', 'SET_ITEMS', 'OPTIONS_CHANGED']) {
    if (emptied.highlightedIndex === -1) break;
    emptied = machine.send({ type, options: [], items: [] });
  }
  assert.equal(emptied.highlightedIndex, -1, 'empty options must reset highlightedIndex to -1');
  assert.equal(machine.getState().highlightedIndex, -1);
});

// ---------------------------------------------------------------------------
// DS-P2-5: UISpec validator blocks NaN numeric fields and restricted rights
// ---------------------------------------------------------------------------

test('DS-P2-5: validateUiSpec flags NaN/Infinity numeric fields and rights_status "restricted" as blockers', () => {
  const base = {
    schema_id: 'design.uispec.v1',
    project_id: 'alpha',
    direction_lock_id: 'dna-lock-1',
    routes: [
      {
        id: 'home',
        path: '/',
        nav_depth: 2,
        zones: [{ zone_id: 'main', primary_cta_count: 1, components: ['primary-button'] }],
      },
    ],
    declared_states: ['default', 'loading', 'empty', 'error'],
    rights_status: 'cleared',
  };
  assert.equal(validateUiSpec(base).pass, true, 'clean UISpec should pass');

  const nanSpec = structuredClone(base);
  nanSpec.routes[0].nav_depth = NaN;
  const nanReport = validateUiSpec(nanSpec);
  assert.equal(nanReport.pass, false, 'NaN numeric field must fail');
  assert.ok(nanReport.issues.some((i) => i.severity === 'blocker'), 'NaN numeric field must be a blocker');

  const infSpec = structuredClone(base);
  infSpec.routes[0].zones[0].primary_cta_count = Infinity;
  const infReport = validateUiSpec(infSpec);
  assert.equal(infReport.pass, false, 'Infinity numeric field must fail');
  assert.ok(infReport.issues.some((i) => i.severity === 'blocker'), 'Infinity numeric field must be a blocker');

  const restricted = validateUiSpec({ ...base, rights_status: 'restricted' });
  assert.equal(restricted.pass, false, 'rights_status: restricted must fail');
  assert.ok(
    restricted.issues.some((i) => i.severity === 'blocker' && i.evidence.includes('rights_status')),
    'rights_status: restricted must produce a blocker on $.rights_status',
  );
});

// ---------------------------------------------------------------------------
// DS-P2-6: visual-gate cellPass honors focusInfo
// ---------------------------------------------------------------------------

function makeMockBrowserFactory(focusInfo) {
  const browser = {
    newContext: async () => ({
      newPage: async () => ({
        goto: async () => {},
        evaluate: async (fn, arg) => {
          if (typeof arg === 'number') return { overflow: false, smallTargets: [] };
          if (String(fn || '').includes('activeElement')) return focusInfo;
          return undefined;
        },
        keyboard: { press: async () => {} },
        screenshot: async () => Buffer.from('mock-screenshot'),
      }),
      close: async () => {},
    }),
    close: async () => {},
  };
  return async () => browser;
}

test('DS-P2-6: visual-gate cellPass fails on unreachable focus or invisible focus indicator', async () => {
  const badFocusCases = [
    { reached: false },
    { reached: true, outlineStyle: 'none', boxShadow: 'none' },
  ];
  for (const focusInfo of badFocusCases) {
    const report = await runVisualGate({
      browserFactory: makeMockBrowserFactory(focusInfo),
      url: 'http://localhost/t490-mock',
      matrix: 'quick',
    });
    assert.equal(report.overallStatus, 'FAIL', `expected FAIL for focusInfo ${JSON.stringify(focusInfo)}`);
    assert.ok(report.receipts.length > 0);
    assert.ok(
      report.receipts.every((r) => r.capture_status === 'FAIL'),
      `every receipt must be FAIL for focusInfo ${JSON.stringify(focusInfo)}`,
    );
    assert.ok(report.checks.every((c) => c.status === 'FAIL'));
  }

  const goodFocus = await runVisualGate({
    browserFactory: makeMockBrowserFactory({
      reached: true,
      tag: 'button',
      outlineWidth: '2px',
      outlineStyle: 'solid',
      boxShadow: 'none',
    }),
    url: 'http://localhost/t490-mock',
    matrix: 'quick',
  });
  assert.equal(goodFocus.overallStatus, 'PASS', 'visible focus indicator must pass the mock gate');
  assert.ok(goodFocus.receipts.every((r) => r.capture_status === 'PASS'));
});
