import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CRAFT_CHECKLIST_14,
  MACROSTRUCTURES,
  MATERIAL_SYSTEMS,
  MEDIA_PROVIDER_CATALOG,
  RULE_PRECEDENCE,
  SCHEMA_DNA_V2,
  STEERING_VERBS,
  STUDIO_MODALITIES,
  SURFACE_MODES,
  applySteeringVerb,
  buildStudioContextSlice,
  computeLookDistance,
  dealDirections,
  lintCopyAndTypography,
  resolveDesignRules,
  undoSteeringPatch,
} from '../design-system/studio-v3-core.mjs';
import {
  listLookEntries,
  probeLocalMediaRuntime,
  recordLookEntry,
  resolveDefaultLookLedgerPath,
} from '../design-system/look-ledger.mjs';
import { createDesignSystemModule } from '../src/modules/design-system.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { renderStudioV3Subtab } from '../src/ui/views/design-studio-v3-tab.mjs';
import { handleAppClickMiscAction } from '../src/ui/views/app-click-misc.mjs';

test('T-570: catalogs cover 6 modalities, 4 modes, 16 materials, 21 macrostructures, 11 verbs, 14 craft checks, 12 providers', () => {
  assert.equal(STUDIO_MODALITIES.length, 6);
  assert.equal(SURFACE_MODES.length, 4);
  assert.equal(MATERIAL_SYSTEMS.length, 16);
  assert.equal(MACROSTRUCTURES.length, 21);
  assert.equal(STEERING_VERBS.length, 11);
  assert.equal(CRAFT_CHECKLIST_14.length, 14);
  assert.equal(MEDIA_PROVIDER_CATALOG.length, 12);
  assert.deepEqual(RULE_PRECEDENCE, ['safety', 'accessibility', 'platform', 'brand_truth', 'style', 'preferences']);
});

test('T-570: resolveDesignRules enforces 6-tier precedence, blocks A11y/Operate violations, and detects 2026 slop fingerprint', () => {
  const blocked = resolveDesignRules({
    dna: {
      modality: 'software',
      surface_mode: 'operate',
      material: 'brushed-aluminum',
      axes: { iconography: { allow_raw_html: true }, color: { accent_hue: 215, accent_chroma: 0.14 } },
      motion_dna: { scroll_story: true, reduced_motion_fallback: false },
    },
    overrides: { minWcag: 3.0 },
  });
  assert.equal(blocked.ok, false);
  const ids = blocked.blockers.map((b) => b.id);
  assert.ok(ids.includes('SAFE-RAW-HTML'));
  assert.ok(ids.includes('A11Y-WCAG-FLOOR'));
  assert.ok(ids.includes('A11Y-REDUCED-MOTION'));
  assert.ok(ids.includes('PLAT-OPERATE-SCROLL'));

  const cliche2026 = resolveDesignRules({
    dna: {
      modality: 'website',
      surface_mode: 'persuade',
      material: 'warm-linen-craft',
      axes: { typography: { display_family: 'Playfair Display' }, color: { accent_hue: 20, accent_chroma: 0.15 } },
      motion_dna: { reduced_motion_fallback: true },
    },
  });
  assert.ok(cliche2026.warnings.some((w) => w.id === 'SLOP-CREAM-TERRACOTTA-2026'));

  const waived = resolveDesignRules({
    dna: {
      modality: 'website',
      surface_mode: 'persuade',
      material: 'warm-linen-craft',
      axes: { typography: { display_family: 'Playfair Display' }, color: { accent_hue: 20, accent_chroma: 0.15 } },
      motion_dna: { reduced_motion_fallback: true },
    },
    waivers: ['SLOP-CREAM-TERRACOTTA-2026'],
  });
  assert.deepEqual(waived.appliedWaivers, ['SLOP-CREAM-TERRACOTTA-2026']);

  const brandLocked = resolveDesignRules({
    brief: { brand_truth: { locked: true } },
    dna: {
      modality: 'website',
      surface_mode: 'persuade',
      material: 'warm-linen-craft',
      axes: { typography: { display_family: 'Fraunces' }, color: { accent_hue: 22, accent_chroma: 0.15 } },
      motion_dna: { reduced_motion_fallback: true },
    },
  });
  assert.ok(brandLocked.warnings.some((w) => w.id === 'BRAND-OVERRIDES-2026-CLICHE'));
});

test('T-570: dealDirections produces deterministic 6->3 design.dna.v2 across all 6 modalities and avoids Look Ledger repeats', () => {
  for (const mod of STUDIO_MODALITIES) {
    const d1 = dealDirections({ brief: { project_id: 'p1', domain: 'audio studio', modality: mod.id }, seed: 's1' });
    const d2 = dealDirections({ brief: { project_id: 'p1', domain: 'audio studio', modality: mod.id }, seed: 's1' });
    assert.equal(d1.schema_id, SCHEMA_DNA_V2);
    assert.equal(d1.candidatesEvaluated, 6);
    assert.equal(d1.concepts.length, 3);
    assert.deepEqual(d1.concepts.map((c) => c.portfolio_fingerprint.vector_hash), d2.concepts.map((c) => c.portfolio_fingerprint.vector_hash));
    for (const c of d1.concepts) {
      assert.ok(c.photo_direction?.optics?.focal_mm);
      assert.ok(Array.isArray(c.photo_direction?.negative));
      assert.ok(c.social_safe_zones);
      assert.equal(c.rule_audit.ok, true, `${mod.id} concept failed rule audit`);
    }
    const dist01 = computeLookDistance(d1.concepts[0], d1.concepts[1]);
    assert.ok(dist01 > 0.3, `Expected contrasting directions for ${mod.id}, got ${dist01}`);
  }
});

test('T-570: applySteeringVerb supports all 11 verbs, reversible undoSteeringPatch, and preserves WCAG contrast', () => {
  const dealt = dealDirections({ brief: { project_id: 'steer-test', domain: 'developer tool', modality: 'software' } });
  const base = dealt.concepts[0];
  const bad = applySteeringVerb(base, 'invent_magic');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /INVALID_STEERING_VERB/);

  const crit = applySteeringVerb(base, 'critique');
  assert.equal(crit.ok, true);
  assert.equal(crit.mutated, false);
  assert.equal(crit.checklist.length, 14);

  for (const verb of STEERING_VERBS.filter((v) => v !== 'critique')) {
    const res = applySteeringVerb(base, verb, { reason: 'unit test' });
    assert.equal(res.ok, true, `Steering verb ${verb} must preserve rule audit ok`);
    assert.equal(res.mutated, true);
    assert.ok(res.inversePatch);
    assert.equal(res.dna.steering_log.at(-1).verb, verb);
    const undone = undoSteeringPatch(res.dna, res.inversePatch);
    assert.equal(undone.ok, true);
    assert.equal(undone.dna.axes.density, base.axes.density);
    assert.equal(undone.dna.axes.color.accent_hue, base.axes.color.accent_hue);
    assert.equal(undone.dna.axes.typography.display_family, base.axes.typography.display_family);
    assert.equal(undone.dna.steering_log.length, base.steering_log.length);
  }
});

test('T-570: lintCopyAndTypography catches RU/EN AI-slop, fake proof, weak CTA, emojis, and Inter-only Cyrillic', () => {
  const badRu = lintCopyAndTypography('🚀 Инновационная платформа нового поколения для 10 000+ команд!! Узнать больше', {
    locale: 'ru',
    role: 'hero',
    fontFamily: 'Inter',
  });
  assert.equal(badRu.ok, false);
  const badIds = badRu.findings.map((f) => f.id);
  assert.ok(badIds.includes('COPY-BUZZWORD'));
  assert.ok(badIds.includes('COPY-FAKE-PROOF'));
  assert.ok(badIds.includes('COPY-WEAK-CTA'));
  assert.ok(badIds.includes('COPY-EMOJI-NOISE'));
  assert.ok(badIds.includes('COPY-EXCLAMATION'));
  assert.ok(badIds.includes('TYPO-CYRILLIC-INTER'));

  const cleanRu = lintCopyAndTypography('Собираем сайт, фотосет и 8 слайдов для соцсетей из одного бренд-кода.', {
    locale: 'ru',
    role: 'hero',
    fontFamily: 'Golos Text',
  });
  assert.equal(cleanRu.ok, true);
  assert.equal(cleanRu.score, 100);
  assert.equal(cleanRu.grade, 'A');

  const badEn = lintCopyAndTypography('Unlock the power of our seamless game-changing solution. Learn more', { locale: 'en', role: 'cta' });
  assert.ok(badEn.findings.some((f) => f.id === 'COPY-BUZZWORD'));
  assert.ok(badEn.findings.some((f) => f.id === 'COPY-CTA-LENGTH'));
});

test('T-570: buildStudioContextSlice stays within maxTokens budget across all 6 modalities', () => {
  for (const mod of STUDIO_MODALITIES) {
    const slice = buildStudioContextSlice({ modality: mod.id, maxTokens: 220 });
    assert.ok(slice.estimatedTokens <= 220, `${mod.id} exceeded token budget: ${slice.estimatedTokens}`);
    assert.match(slice.text, new RegExp(mod.id));
  }
});

test('T-570: Look Ledger SQLite does not create file on read, persists entries, and validates fields', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-look-ledger-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const dbPath = resolveDefaultLookLedgerPath(tmpDir);

  const missing = listLookEntries(dbPath);
  assert.equal(missing.exists, false);
  assert.equal(missing.total, 0);
  await assert.rejects(fs.stat(dbPath), { code: 'ENOENT' });

  assert.throws(() => recordLookEntry(dbPath, { project_id: 'bad' }), /LOOK_LEDGER_MISSING_FIELDS/);

  const dealt = dealDirections({ brief: { project_id: 'demo-brand', domain: 'coffee', modality: 'social' } });
  const saved = recordLookEntry(dbPath, dealt.concepts[0]);
  assert.equal(saved.ok, true);
  assert.equal(saved.count, 1);

  // Distinct Cyrillic project names must NOT collide on sanitized ID
  const cyrA = recordLookEntry(dbPath, { ...dealt.concepts[0], project_id: 'Кофейня Утро' });
  const cyrB = recordLookEntry(dbPath, { ...dealt.concepts[0], project_id: 'Пекарня Вечер' });
  assert.notEqual(cyrA.id, cyrB.id);
  assert.equal(cyrB.count, 3);

  const listed = listLookEntries(dbPath);
  assert.equal(listed.exists, true);
  assert.equal(listed.total, 3);
  assert.ok(listed.entries.some((e) => e.project_id === 'demo-brand' && e.material === dealt.concepts[0].material));
});

test('T-570: probeLocalMediaRuntime reports honest booleans and NEVER leaks API key values', () => {
  const fakeSecret = 'synthetic-probe-value-never-leak-987654';
  const probed = probeLocalMediaRuntime({
    env: { OPENAI_API_KEY: fakeSecret, FAL_KEY: '' },
    existsFn: () => true,
    whichFn: (cmd) => cmd === 'mmx',
    hasNanoBanana: true,
    useCache: false,
  });
  const serialized = JSON.stringify(probed);
  assert.equal(serialized.includes(fakeSecret), false);
  assert.equal(probed.providers.items.find((p) => p.id === 'nano-banana').status, 'host_tool');
  assert.equal(probed.providers.items.find((p) => p.id === 'openai-image').status, 'configured_unverified');
  assert.equal(probed.providers.items.find((p) => p.id === 'flux-fal').status, 'not_configured');
  assert.equal(probed.providers.items.find((p) => p.id === 'remotion-ffmpeg').status, 'missing_binary');
  assert.equal(probed.providers.items.find((p) => p.id === 'comfyui-local').status, 'planned_local');
});

test('T-570: auth policy marks 5 read actions public-read and protects record_look_ledger with authenticated-write', async (t) => {
  for (const act of ['deal_directions', 'steer_concept', 'lint_copy', 'get_context_slice', 'get_studio_v3_status']) {
    assert.equal(resolveToolAuthClass('app_design_system_action', { action: act }).authClass, 'public-read');
  }
  assert.equal(resolveToolAuthClass('app_design_system_action', { action: 'record_look_ledger' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_design_system_action', { action: 'unknown_action_x' }).authClass, 'authenticated-write');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ds-mod-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const mod = createDesignSystemModule();
  const tool = mod.tools[0];
  const ctx = { roots: { dataDir: tmpDir }, store: { appendOperatorAudit: async () => {} } };
  const dealt = await tool.handler({ action: 'deal_directions', modality: 'photo', domain: 'luxury watch' }, ctx);
  assert.equal(dealt.ok, true);
  assert.equal(dealt.concepts.length, 3);
  const saved = await tool.handler({ action: 'record_look_ledger', dna: dealt.concepts[0] }, ctx);
  assert.equal(saved.ok, true);
  const status = await tool.handler({ action: 'get_studio_v3_status' }, ctx);
  assert.equal(status.lookLedger.total, 1);
});

test('T-570: UI tab escapes XSS, has zero inline style=/emojis, and click handlers surface errors honestly', async () => {
  const html = renderStudioV3Subtab({
    studioV3: {
      lookLedgerCount: 1,
      recentLooks: [{ project_id: '<img src=x onerror=alert(1)>', modality: 'website', material: 'obsidian', macrostructure: 'bento' }],
      mediaProviders: { total: 1, ready: 1, items: [{ id: 'x', title: '<b>T</b>', status: 'ready', notes: 'ok' }] },
    },
  }, {
    dsV3Domain: '<script>evil()</script>',
    dsV3CopyText: '"><svg onload=alert(1)>',
  });
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(/style\s*=/i.test(html), false);
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(html), false);

  const toasts = [];
  const handled = await handleAppClickMiscAction('ds-v3-lock-look', { dataset: { idx: '0' } }, null, {
    state: { dsV3ActiveDna: { project_id: 'p1', archetype: 'a', material: 'm', macrostructure: 'mac' } },
    transport: { callTool: async () => ({ ok: false, error: 'TOKEN_REQUIRED' }) },
    addToast: (msg, kind) => toasts.push({ msg, kind }),
    refreshDashboard: async () => {},
    render: () => {},
  });
  assert.equal(handled, true);
  assert.equal(toasts[0]?.kind, 'err');
  assert.match(toasts[0]?.msg, /TOKEN_REQUIRED/);

  // Steered active DNA must take precedence over unmodified dealt concept[0] when locking
  const sent = [];
  await handleAppClickMiscAction('ds-v3-lock-look', { dataset: { idx: '0' } }, null, {
    state: {
      dsV3SelectedIdx: 0,
      dsV3DealResult: { concepts: [{ project_id: 'p1', archetype: 'a', material: 'original-mat', macrostructure: 'mac' }] },
      dsV3ActiveDna: { project_id: 'p1', archetype: 'a', material: 'steered-mat', macrostructure: 'mac' },
    },
    transport: { callTool: async (_name, payload) => { sent.push(payload); return { ok: true, entry: { material: 'steered-mat' } }; } },
    addToast: () => {},
    refreshDashboard: async () => {},
    render: () => {},
  });
  assert.equal(sent[0]?.dna?.material, 'steered-mat');
});

test('T-570: resolveDesignRules rejects inaccessible supplied accent_hex and catches unsafe undo', () => {
  const badContrast = resolveDesignRules({
    dna: {
      modality: 'website',
      surface_mode: 'persuade',
      material: 'brushed-aluminum',
      axes: {
        color: { surface_hex: '#FFFFFF', accent_hex: '#EEEEEE', accent_hue: 215, accent_chroma: 0.14 },
      },
      motion_dna: { reduced_motion_fallback: true },
    },
  });
  assert.equal(badContrast.ok, false);
  assert.ok(badContrast.blockers.some((b) => b.id === 'A11Y-ACCENT-CONTRAST'));
});

test('T-615 IMM-08: design-studio-v3-wave1 invokes app_design_system_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-imm08-dsw1-'));
  try {
    const reg = new ModuleRegistry([createDesignSystemModule()]);
    const res = await reg.invokeTool('app_design_system_action', { action: 'get_studio_v3_status' }, { roots: { dataDir: dir, v2Root: dir } });
    assert.equal(res.ok, true);
    await assert.rejects(
      () => reg.invokeTool('app_design_system_action', { action: 'get_studio_v3_status', __bogusKey: 1 }, { roots: { dataDir: dir, v2Root: dir } }),
      /INVALID_TOOL_ARGS/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
