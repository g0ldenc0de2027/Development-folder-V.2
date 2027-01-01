import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CAROUSEL_PARADIGMS_8,
  LOGO_PARADIGMS,
  PHOTO_STYLE_PRESETS,
  SOCIAL_FORMATS,
  auditLogoSvgCraft,
  buildSocialSlidePack,
  compilePhotoPromptSpec,
  validateSocialSlidePack,
} from '../design-system/creative-studio-logic.mjs';
import {
  buildMediaDispatchPlan,
  exportSocialPackArtifacts,
} from '../design-system/creative-studio-runner.mjs';
import { createDesignSystemModule } from '../src/modules/design-system.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { renderStudioV3CreativeSection } from '../src/ui/views/design-studio-v3-creative.mjs';
import { handleAppClickMiscAction } from '../src/ui/views/app-click-misc.mjs';

test('T-572: Wave 3 catalogs cover 8 photo presets, 6 logo paradigms, 6 social formats, and 8 carousel paradigms', () => {
  assert.equal(PHOTO_STYLE_PRESETS.length, 8);
  assert.equal(LOGO_PARADIGMS.length, 6);
  assert.equal(SOCIAL_FORMATS.length, 6);
  assert.equal(CAROUSEL_PARADIGMS_8.length, 8);
});

test('T-572: compilePhotoPromptSpec inherits DNA, emits valid quoted YAML and 5 provider payloads, flags slop terms', () => {
  assert.equal(compilePhotoPromptSpec({ subject: '   ' }).ok, false);
  const res = compilePhotoPromptSpec({
    subject: 'Кожаная сумка "Nord":\nдневной свет, ultra detailed hdr',
    presetId: 'product-macro-tactile',
    aspect: '4:5',
    dna: { axes: { color: { surface_hex: '#111317', ink_hex: '#EEF1F4', accent_hex: '#0E7C86' } } },
    seed: 'abc',
  });
  assert.equal(res.ok, true);
  assert.equal(res.schema_id, 'design.photo_prompt.v1');
  assert.ok(res.warnings.some((w) => w.id === 'PHOTO-SLOP-TERM'));
  assert.ok(res.yamlSpec.includes('#111317'));
  assert.ok(res.yamlSpec.includes('#0E7C86'));
  assert.equal(Array.isArray(res.providerPayloads['minimax-mmx'].argv), true);
  assert.equal(res.providerPayloads['comfyui-local'].workflow_params.steps, 28);
  assert.equal(res.providerPayloads['openai-image'].model, 'gpt-image-1');
  assert.ok(res.negative.includes('plastic skin'));
});

test('T-572: auditLogoSvgCraft passes clean mark and blocks XSS, external URLs, missing viewBox, and flags 16px/mono/squint', () => {
  const clean = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="8" y="8" width="48" height="48" rx="8" fill="#11161C"/><path d="M22 42V22h12c7 0 11 4 11 10s-4 10-11 10H22z" fill="#F3F5F7"/></svg>';
  const ok = auditLogoSvgCraft(clean, { brandName: 'Nord' });
  assert.equal(ok.ok, true);
  assert.equal(ok.score, 100);
  assert.equal(ok.checks.security, true);
  assert.equal(ok.checks.scale16px, true);
  assert.equal(ok.checks.monochrome, true);

  const xss = auditLogoSvgCraft('<svg viewBox="0 0 64 64"><script>alert(1)</script><image href="https://evil.test/x.png"/></svg>');
  assert.equal(xss.ok, false);
  assert.ok(xss.blockers.some((b) => b.id === 'LOGO-SEC-XSS'));
  assert.ok(xss.blockers.some((b) => b.id === 'LOGO-SEC-EXTERNAL'));

  const entityXss = auditLogoSvgCraft('<svg viewBox="0 0 64 64"><a href="java&#x73;cript:alert(1)"><circle r="10"/></a></svg>');
  assert.equal(entityXss.ok, false);
  assert.equal(entityXss.checks.security, false);

  const messy = `<svg><linearGradient id="g"/><path stroke-width="0.2" d="M0 0"/>${'<circle r="1" fill="#111"/>'.repeat(20)}<rect fill="#e11"/><rect fill="#1e1"/><rect fill="#11e"/><rect fill="#ee1"/></svg>`;
  const bad = auditLogoSvgCraft(messy);
  assert.equal(bad.ok, false);
  assert.ok(bad.blockers.some((b) => b.id === 'LOGO-NO-VIEWBOX'));
  assert.ok(bad.warnings.some((w) => w.id === 'LOGO-MONO-GRADIENT'));
  assert.ok(bad.warnings.some((w) => w.id === 'LOGO-SQUINT-COMPLEX'));
  assert.ok(bad.warnings.some((w) => w.id === 'LOGO-COLOR-COUNT'));
});

test('T-572: Social/App Store/Deck Factory catches panorama seams, Reels safe-zone, YouTube overflow, CTA contrast & XSS', () => {
  const pack = buildSocialSlidePack({
    formatId: 'ig_carousel',
    paradigmId: 'specimen-journal',
    title: '<script>xss()</script> Сборка бренда',
  });
  assert.equal(pack.ok, true);
  assert.equal(pack.htmlPreview.includes('<script>'), false);
  assert.equal(/style\s*=/i.test(pack.htmlPreview), false);

  const reelsFail = validateSocialSlidePack({
    formatId: 'reels_cover',
    slides: [{ headline: 'Инновационная платформа', body: 'ok', box: { x: 100, y: 80, w: 300, h: 120 } }],
    palette: { accentHex: '#EEEEEE', ctaFgHex: '#FFFFFF' },
  });
  assert.equal(reelsFail.ok, false);
  assert.ok(reelsFail.blockers.some((b) => b.id === 'SOC-CTA-CONTRAST'));
  assert.ok(reelsFail.blockers.some((b) => b.id === 'SOC-SAFEZONE-OVERLAP'));
  assert.ok(reelsFail.warnings.some((w) => w.id === 'SOC-COPY-SLOP'));

  const panoFail = validateSocialSlidePack({
    formatId: 'appstore_panorama',
    slides: [{ headline: 'Панорама', body: 'ok', crossesSeam: true }],
    palette: { accentHex: '#1E4E8C', ctaFgHex: '#FFFFFF' },
  });
  assert.ok(panoFail.blockers.some((b) => b.id === 'SOC-SEAM-CROSS'));

  const ytOverflow = validateSocialSlidePack({
    formatId: 'youtube_thumb',
    slides: [{ headline: 'Один два три четыре пять шесть семь', body: '', box: { x: 1120, y: 660, w: 120, h: 50 } }],
    palette: { accentHex: '#1E4E8C', ctaFgHex: '#FFFFFF' },
  });
  assert.ok(ytOverflow.warnings.some((w) => w.id === 'SOC-WORD-OVERFLOW'));
  assert.ok(ytOverflow.blockers.some((b) => b.id === 'SOC-SAFEZONE-OVERLAP'));
});

test('T-572: runner dispatches honestly without leaking secrets and exports social pack atomically', async (t) => {
  const photoSpec = compilePhotoPromptSpec({ subject: 'Керамическая чашка на льне', providerId: 'openai-image' });
  const plan = buildMediaDispatchPlan({
    photoSpec,
    runtime: {
      providers: {
        items: [
          { id: 'nano-banana', status: 'host_tool' },
          { id: 'minimax-mmx', status: 'ready' },
          { id: 'openai-image', status: 'not_configured' },
          { id: 'flux-fal', status: 'not_configured' },
          { id: 'comfyui-local', status: 'planned_local' },
        ],
      },
    },
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.recommendedProvider, 'minimax-mmx');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-social-export-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const pack = buildSocialSlidePack({ title: 'Тест экспорта' });
  const exp = await exportSocialPackArtifacts({
    pack,
    outDir: tmpDir,
    runCdpCheck: true,
    cdpRunner: async () => ({ status: 'PASS', score: 100 }),
  });
  assert.equal(exp.ok, true);
  assert.match(exp.sha256, /^[0-9a-f]{64}$/);
  assert.equal(exp.visualCheck.status, 'PASS');
  assert.ok((await fs.readFile(exp.htmlPath, 'utf8')).includes('<!doctype html>'));

  // Tampered htmlPreview must fail hash integrity check before writing
  const tampered = await exportSocialPackArtifacts({
    pack: { ...pack, htmlPreview: pack.htmlPreview + '<!-- tamper -->' },
    outDir: tmpDir,
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.error, 'SOCIAL_PACK_HASH_MISMATCH');

  // CDP failure must NOT return ok: true
  const failedCdp = await exportSocialPackArtifacts({
    pack,
    outDir: tmpDir,
    runCdpCheck: true,
    cdpRunner: async () => ({ status: 'FAIL', score: 20 }),
  });
  assert.equal(failedCdp.ok, false);
  assert.equal(failedCdp.error, 'SOCIAL_PACK_CDP_FAILED');

  // None executable returns empty recommendedProvider
  const noneExec = buildMediaDispatchPlan({
    photoSpec,
    runtime: { providers: { items: [{ id: 'openai-image', status: 'not_configured' }] } },
  });
  assert.equal(noneExec.recommendedProvider, '');
  assert.equal(noneExec.recommendedStatus, 'none_executable');
});

test('T-572: auth policy, module dispatch, UI XSS/style/emoji guards, and honest error toasts', async () => {
  for (const act of ['compile_photo_prompt', 'audit_logo_svg', 'build_social_pack']) {
    assert.equal(resolveToolAuthClass('app_design_system_action', { action: act }).authClass, 'public-read');
  }
  const mod = createDesignSystemModule();
  const tool = mod.tools[0];
  const p = await tool.handler({ action: 'compile_photo_prompt', photoSubject: 'Флакон на камне' }, {});
  assert.equal(p.ok, true);
  assert.ok(p.dispatchPlan);

  const l = await tool.handler({ action: 'audit_logo_svg', svgSource: '<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="10" fill="#111"/></svg>' }, {});
  assert.equal(l.ok, true);

  const sp = await tool.handler({ action: 'build_social_pack', socialFormat: 'deck_16x9', packTitle: 'Запуск' }, {});
  assert.equal(sp.ok, true);

  const html = renderStudioV3CreativeSection({}, {
    dsV3PhotoSubject: '<script>x</script>',
    dsV3SocialTitle: '<img src=x onerror=1>',
  });
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(/style\s*=/i.test(html), false);
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(html), false);

  const toasts = [];
  await handleAppClickMiscAction('ds-v3-photo-compile', { dataset: {} }, null, {
    state: { dsV3PhotoSubject: '' },
    transport: { callTool: async () => ({ ok: false, error: 'PHOTO_SUBJECT_REQUIRED' }) },
    addToast: (msg, kind) => toasts.push({ msg, kind }),
    render: () => {},
  });
  assert.equal(toasts[0]?.kind, 'err');
  assert.match(toasts[0]?.msg, /PHOTO_SUBJECT_REQUIRED/);
});

test('T-615 IMM-08: design-studio-v3-wave3 invokes app_design_system_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createDesignSystemModule()]);
  const res = await reg.invokeTool('app_design_system_action', { action: 'compile_photo_prompt', photoSubject: 'Флакон на камне' }, {});
  assert.equal(res.ok, true);
  await assert.rejects(
    () => reg.invokeTool('app_design_system_action', { action: 'compile_photo_prompt', __bogusKey: 1 }, {}),
    /INVALID_TOOL_ARGS/,
  );
});
