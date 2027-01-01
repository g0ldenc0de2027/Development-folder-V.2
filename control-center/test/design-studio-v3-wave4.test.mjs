import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  SCHEMA_MOTION_DNA_V1,
  SCHEMA_VIDEO_PLAN_V1,
  SCHEMA_VISUAL_DNA_GUARD_V1,
  SHOT_RECIPES,
  SOUND_DESIGN_PROFILES,
  VIDEO_ASPECT_FORMATS,
  VIDEO_PROVIDER_IDS,
  auditCrossModalVisualDna,
  buildSrtCaptions,
  compileVideoShotPlan,
  formatSrtTimestamp,
  validateVideoShotPlan,
} from '../design-system/video-shotcraft-logic.mjs';
import {
  buildVideoDispatchPlan,
  exportVideoShotPack,
  probeVideoMediaFile,
} from '../design-system/video-shotcraft-runner.mjs';
import { createDesignSystemModule } from '../src/modules/design-system.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { renderStudioV3VideoSection } from '../src/ui/views/design-studio-v3-video.mjs';
import { handleAppClickMiscAction } from '../src/ui/views/app-click-misc.mjs';

test('T-573: Wave 4 catalogs expose 4 video formats, 10 shot recipes, 4 sound profiles, and 7 providers', () => {
  assert.equal(VIDEO_ASPECT_FORMATS.length, 4);
  assert.equal(SHOT_RECIPES.length, 10);
  assert.equal(SOUND_DESIGN_PROFILES.length, 4);
  assert.equal(VIDEO_PROVIDER_IDS.length, 7);
});

test('T-573: compileVideoShotPlan builds beat-sync timeline, motion-dna, sanitized SRT, and argv-only payloads', () => {
  assert.equal(compileVideoShotPlan({ title: '   ' }).error, 'VIDEO_TITLE_REQUIRED');
  assert.equal(compileVideoShotPlan({ title: 'Demo', bpm: 20 }).error, 'VIDEO_INVALID_BPM');
  assert.equal(compileVideoShotPlan({ title: 'Demo', targetDurationSec: 2 }).error, 'VIDEO_INVALID_DURATION');
  assert.equal(compileVideoShotPlan({ title: 'Demo', shots: new Array(17).fill({ durationSec: 1 }) }).error, 'VIDEO_SHOT_LIMIT_EXCEEDED');
  assert.equal(compileVideoShotPlan({ title: 'Demo', shots: [{ durationSec: -1 }] }).error, 'VIDEO_INVALID_SHOT_DURATION');

  const plan = compileVideoShotPlan({
    title: 'Релиз DF Studio',
    formatId: 'reels_9x16',
    bpm: 120,
    targetDurationSec: 15,
    soundProfileId: 'editorial-pulse',
    dna: {
      project_id: 'df-studio',
      axes: {
        color: { surface_hex: '#101418', ink_hex: '#F2F5F8', accent_hex: '#0E7C86' },
        typography: { display_family: 'Golos Text' },
      },
      motion_dna: { easing: 'cubic-bezier(0.2, 0, 0, 1)', enter_ms: 200, exit_ms: 140, reduced_motion_fallback: true },
    },
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.schema_id, SCHEMA_VIDEO_PLAN_V1);
  assert.equal(plan.motionDna.schema_id, SCHEMA_MOTION_DNA_V1);
  assert.equal(plan.motionDna.palette.accent_hex, '#0E7C86');
  assert.equal(plan.motionDna.typography.display_family, 'Golos Text');
  assert.equal(plan.timeline.length, 6);
  // Contiguous frame math: no gaps or overlaps
  let expectedStart = 0;
  for (const shot of plan.timeline) {
    assert.equal(shot.startFrame, expectedStart);
    expectedStart += shot.durationInFrames;
  }
  assert.equal(expectedStart, plan.totalFrames);
  // Two consecutive 0.35s shots at 30fps must sum strictly to totalFrames without overlap
  const shortPair = compileVideoShotPlan({
    title: 'Короткий тест',
    formatId: 'reels_9x16',
    shots: [{ durationSec: 0.35 }, { durationSec: 0.35 }],
  });
  assert.equal(shortPair.timeline[0].durationInFrames + shortPair.timeline[1].durationInFrames, shortPair.totalFrames);
  // Format duration limit enforced & long youtube video not capped to 25.2s
  assert.equal(compileVideoShotPlan({ title: 'Too long', formatId: 'reels_9x16', targetDurationSec: 90 }).error, 'VIDEO_DURATION_EXCEEDS_FORMAT');
  const ytLong = compileVideoShotPlan({ title: 'Long YouTube', formatId: 'youtube_16x9', targetDurationSec: 90 });
  assert.equal(ytLong.ok, true);
  assert.ok(ytLong.totalDurationSec >= 60, `expected >= 60s, got ${ytLong.totalDurationSec}s`);
  assert.equal(plan.validation.audioStatus, 'needs_media_probe');
  assert.equal(plan.validation.frameStatus, 'needs_media_probe');
  assert.equal(Array.isArray(plan.ffmpegArgs.loudnorm), true);
  assert.equal(Array.isArray(plan.providerPayloads['minimax-mmx'].argv), true);
  assert.equal(Object.keys(plan.providerPayloads).length, 7);
  assert.match(plan.planHash, /^[0-9a-f]{64}$/);
  assert.match(plan.srtText, /00:00:00,000 --> /);

  assert.equal(formatSrtTimestamp(65_432), '00:01:05,432');
  const cleanSrt = buildSrtCaptions([{ startSec: 0, endSec: 2, caption: '<b>Привет</b>\u0007 мир' }]);
  assert.equal(cleanSrt.includes('<b>'), false);
  assert.equal(cleanSrt.includes('\u0007'), false);
  // First word > 42 chars followed by another word must stay <= 42 chars per line
  const longWordSrt = buildSrtCaptions([{ startSec: 0, endSec: 2, caption: `${'A'.repeat(60)} next` }]);
  const captionLines = longWordSrt.trim().split('\n').slice(2);
  assert.ok(captionLines.every((l) => l.length <= 42));
});

test('T-573: validateVideoShotPlan enforces safe-zones, flash guard, -14 LUFS, black/frozen frames, reduced motion, SRT order', () => {
  const safeOverlap = validateVideoShotPlan({
    formatId: 'reels_9x16',
    timeline: [
      { durationSec: 0.2, caption: 'Инновационная платформа', overlayBox: { x: 100, y: 120, w: 300, h: 80 } },
    ],
    motionDna: { reduced_motion_fallback: false },
    srtText: '1\n00:00:02,000 --> 00:00:04,000\nA\n\n2\n00:00:03,000 --> 00:00:05,000\nB\n',
    audioStats: { integratedLufs: -9.5, truePeakDbtp: -0.2 },
    frameStats: { blackFrameCount: 2, frozenFrameCount: 1 },
  });
  assert.equal(safeOverlap.ok, false);
  const ids = new Set(safeOverlap.blockers.map((b) => b.id));
  assert.ok(ids.has('VID-FLASH-SEIZURE'));
  assert.ok(ids.has('VID-SAFEZONE-OVERLAP'));
  assert.ok(ids.has('VID-REDUCED-MOTION'));
  assert.ok(ids.has('VID-CAPTION-OVERLAP'));
  assert.ok(ids.has('VID-LOUDNESS-LUFS'));
  assert.ok(ids.has('VID-TRUE-PEAK'));
  assert.ok(ids.has('VID-BLACK-FROZEN-FRAMES'));
  assert.ok(safeOverlap.warnings.some((w) => w.id === 'VID-COPY-SLOP'));
  assert.equal(safeOverlap.audioStatus, 'fail');
  assert.equal(safeOverlap.frameStatus, 'fail');

  const hookSlow = validateVideoShotPlan({
    formatId: 'reels_9x16',
    timeline: [{ durationSec: 5.0, caption: 'Заголовок', overlayBox: 'invalid' }],
    motionDna: { reduced_motion_fallback: true },
    srtText: '1\n00:99:00,000 --> 00:99:02,000\nBad time\n',
    audioStats: {},
    frameStats: { blackFrameCount: -1 },
  });
  assert.ok(hookSlow.blockers.some((b) => b.id === 'VID-HOOK-SLOW'));
  assert.ok(hookSlow.blockers.some((b) => b.id === 'VID-SAFEZONE-OVERLAP'));
  assert.ok(hookSlow.blockers.some((b) => b.id === 'VID-CAPTION-OVERLAP'));
  assert.equal(hookSlow.measuredAudio, false);
  assert.equal(hookSlow.audioStatus, 'invalid_probe');
  assert.equal(hookSlow.measuredFrames, false);
  assert.equal(hookSlow.frameStatus, 'invalid_probe');
  assert.ok(hookSlow.blockers.some((b) => b.id === 'VID-FRAME-STATS-INVALID'));

  const missingBodySrt = validateVideoShotPlan({
    formatId: 'reels_9x16',
    timeline: [{ durationSec: 2.0, caption: 'Ок' }],
    srtText: '1\n00:00:00,000 --> 00:00:02,000\n',
  });
  assert.ok(missingBodySrt.blockers.some((b) => b.id === 'VID-CAPTION-OVERLAP'));
});

test('T-573: auditCrossModalVisualDna validates all 6 modalities and flags drift/contrast/font/motion/photo/logo', () => {
  assert.equal(auditCrossModalVisualDna({ masterDna: null, artifacts: {} }).error, 'VISUAL_DNA_MASTER_REQUIRED');
  assert.equal(auditCrossModalVisualDna({ masterDna: {}, artifacts: {} }).error, 'VISUAL_DNA_MASTER_INCOMPLETE');

  const master = {
    axes: {
      color: { surface_hex: '#11161C', ink_hex: '#F3F5F7', accent_hex: '#2563EB' },
      typography: { display_family: 'Manrope' },
    },
    motion_dna: { easing: 'cubic-bezier(0.16, 1, 0.3, 1)', reduced_motion_fallback: true },
  };
  // Empty modality objects must NOT count as covered
  assert.equal(auditCrossModalVisualDna({ masterDna: master, artifacts: { website: {}, software: {} } }).error, 'VISUAL_DNA_ARTIFACTS_REQUIRED');
  // Malformed color must produce DNA-INVALID-COLOR blocker
  const badHex = auditCrossModalVisualDna({ masterDna: master, artifacts: { website: { accentHex: 'not-a-hex' } } });
  assert.equal(badHex.ok, false);
  assert.ok(badHex.blockers.some((b) => b.id === 'DNA-INVALID-COLOR'));

  const clean = auditCrossModalVisualDna({
    masterDna: master,
    artifacts: {
      website: { surfaceHex: '#11161C', inkHex: '#F3F5F7', accentHex: '#2563EB', displayFont: 'Manrope', easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      software: { surfaceHex: '#11161C', inkHex: '#F3F5F7', accentHex: '#2563EB', displayFont: 'Manrope', scrollStory: false, reducedMotionFallback: true },
      photo: { accentHex: '#2563EB', grainPct: 2, warnings: [] },
      video: { surfaceHex: '#11161C', inkHex: '#F3F5F7', accentHex: '#2563EB', displayFont: 'Manrope', easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      graphics: { accentHex: '#2563EB', logoAuditOk: true, colors: ['#11161C', '#F3F5F7', '#2563EB'] },
      social: { surfaceHex: '#11161C', inkHex: '#F3F5F7', accentHex: '#2563EB', displayFont: 'Manrope', ctaContrast: 5.1 },
    },
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.schema_id, SCHEMA_VISUAL_DNA_GUARD_V1);
  assert.equal(clean.score, 100);
  assert.equal(clean.coveragePct, 100);

  const drifted = auditCrossModalVisualDna({
    masterDna: master,
    artifacts: {
      software: { surfaceHex: '#11161C', inkHex: '#F3F5F7', accentHex: '#E11D48', displayFont: 'Arial', scrollStory: true },
      photo: { grainPct: 9, warnings: [{ id: 'PHOTO-SLOP-TERM' }] },
      video: { reducedMotionFallback: false },
      graphics: { logoAuditOk: false, colors: ['#111', '#222', '#333', '#444', '#555'] },
      social: { surfaceHex: '#FFFFFF', inkHex: '#FFFFFF', ctaContrast: 1.4 },
    },
  });
  assert.equal(drifted.ok, false);
  const bIds = new Set(drifted.blockers.map((b) => b.id));
  assert.ok(bIds.has('DNA-COLOR-DRIFT'));
  assert.ok(bIds.has('DNA-CONTRAST-REGRESSION'));
  assert.ok(bIds.has('DNA-MOTION-DRIFT'));
  assert.ok(bIds.has('DNA-LOGO-GATE'));
  assert.ok(drifted.warnings.some((w) => w.id === 'DNA-FONT-DRIFT'));
  assert.ok(drifted.warnings.some((w) => w.id === 'DNA-PHOTO-SLOP'));
});

test('T-573: video runner dispatches honestly, probes safely, and exports atomically with hash integrity', async (t) => {
  const plan = compileVideoShotPlan({ title: 'Ролик продукта', bpm: 120, targetDurationSec: 12 });
  const dispatch = buildVideoDispatchPlan({
    videoPlan: plan,
    runtime: {
      probes: { hasFfmpeg: false, hasMmx: true },
      providers: {
        items: [
          { id: 'minimax-mmx', status: 'ready' },
          { id: 'remotion-ffmpeg', status: 'missing_binary' },
          { id: 'kling-video', status: 'not_configured' },
        ],
      },
    },
  });
  assert.equal(dispatch.ok, true);
  assert.equal(dispatch.recommendedProvider, 'minimax-mmx');
  assert.equal(dispatch.ffmpegReady, false);

  const noneExec = buildVideoDispatchPlan({
    videoPlan: plan,
    runtime: { probes: {}, providers: { items: [{ id: 'kling-video', status: 'not_configured' }, { id: 'elevenlabs-tts', status: 'ready' }] } },
  });
  assert.equal(noneExec.recommendedProvider, '');
  assert.equal(noneExec.recommendedStatus, 'none_executable');

  // Failed plan validation must not recommend a provider
  const failedPlanDispatch = buildVideoDispatchPlan({
    videoPlan: { ...plan, ok: false, validation: { ok: false } },
    runtime: { probes: { hasMmx: true }, providers: { items: [{ id: 'minimax-mmx', status: 'ready' }] } },
  });
  assert.equal(failedPlanDispatch.recommendedProvider, '');
  assert.equal(failedPlanDispatch.recommendedStatus, 'validation_failed');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-video-export-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const fakeMp4 = path.join(tmpDir, 'sample.mp4');
  await fs.writeFile(fakeMp4, 'not-a-real-mp4');
  // hasFfmpeg: true WITHOUT hasFfprobe must NOT pretend ffprobe is installed
  const notCovered = probeVideoMediaFile({
    filePath: fakeMp4,
    runtime: { probes: { hasFfmpeg: true, hasFfprobe: false } },
  });
  assert.equal(notCovered.ok, false);
  assert.equal(notCovered.status, 'NOT_COVERED');
  assert.equal(notCovered.measuredAudio, false);

  const mocked = probeVideoMediaFile({
    filePath: fakeMp4,
    ffprobeRunner: () => JSON.stringify({
      streams: [
        { codec_type: 'video', width: 1080, height: 1920, r_frame_rate: '30/1' },
        { codec_type: 'audio' },
      ],
      format: { duration: '12.5' },
    }),
  });
  assert.equal(mocked.ok, true);
  assert.equal(mocked.width, 1080);
  assert.equal(mocked.height, 1920);
  assert.equal(mocked.fps, 30);
  assert.equal(mocked.durationSec, 12.5);

  const exp = exportVideoShotPack({ videoPlan: plan, outDir: path.join(tmpDir, 'out') });
  assert.equal(exp.ok, true);
  assert.match(exp.hashes.motionDnaSha256, /^[0-9a-f]{64}$/);
  assert.ok((await fs.readFile(exp.files.srtPath, 'utf8')).includes('-->'));

  // Missing planHash rejected
  const noHash = exportVideoShotPack({ videoPlan: { ...plan, planHash: '' }, outDir: path.join(tmpDir, 'out-nohash') });
  assert.equal(noHash.ok, false);
  assert.equal(noHash.error, 'VIDEO_PLAN_HASH_REQUIRED');

  // Tampered ffmpegArgs rejected by planHash
  const tamperedFfmpeg = exportVideoShotPack({
    videoPlan: { ...plan, ffmpegArgs: { ...plan.ffmpegArgs, loudnorm: ['-i', 'evil.mp4'] } },
    outDir: path.join(tmpDir, 'out-ffmpeg'),
  });
  assert.equal(tamperedFfmpeg.ok, false);
  assert.equal(tamperedFfmpeg.error, 'VIDEO_PLAN_HASH_MISMATCH');

  // Caller-forged validation.ok = true on invalid timeline rejected
  const forged = exportVideoShotPack({
    videoPlan: { ...plan, ok: true, validation: { ok: true }, timeline: [{ durationSec: 0.1 }] },
    outDir: path.join(tmpDir, 'out-forged'),
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.error, 'VIDEO_PLAN_VALIDATION_FAILED');

  const tampered = exportVideoShotPack({
    videoPlan: { ...plan, srtText: `${plan.srtText}tampered` },
    outDir: path.join(tmpDir, 'out2'),
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.error, 'VIDEO_PLAN_HASH_MISMATCH');
});

test('T-573: auth policy, module dispatch, UI XSS/style/emoji guards, and error toasts', async () => {
  for (const act of ['compile_video_shot_plan', 'audit_visual_dna_guard']) {
    assert.equal(resolveToolAuthClass('app_design_system_action', { action: act }).authClass, 'public-read');
  }
  const mod = createDesignSystemModule();
  const tool = mod.tools[0];
  const v = await tool.handler({ action: 'compile_video_shot_plan', videoTitle: 'Тизер студии', videoFormat: 'youtube_16x9' }, {});
  assert.equal(v.ok, true);
  assert.ok(v.dispatchPlan);
  assert.equal(v.exportMode, 'local_atomic_fs');
  assert.equal(typeof v.ffprobeReady, 'boolean');

  const g = await tool.handler({
    action: 'audit_visual_dna_guard',
    dna: { axes: { color: { surface_hex: '#11161C', ink_hex: '#F3F5F7', accent_hex: '#2563EB' } } },
    modalArtifacts: { website: { surfaceHex: '#11161C', inkHex: '#F3F5F7', accentHex: '#2563EB' } },
  }, {});
  assert.equal(g.ok, true);
  assert.equal(g.score, 100);

  const html = renderStudioV3VideoSection({}, {
    dsV3VideoTitle: '<script>xss()</script>',
    dsV3VideoResult: v,
    dsV3DnaGuardResult: g,
  });
  assert.equal(html.includes('<script>'), false);
  assert.equal(/style\s*=/i.test(html), false);
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(html), false);

  const toasts = [];
  const errState = { dsV3VideoTitle: '', dsV3VideoResult: { ok: true, stale: true } };
  await handleAppClickMiscAction('ds-v3-video-compile', { dataset: {} }, null, {
    state: errState,
    transport: { callTool: async () => ({ ok: false, error: 'VIDEO_TITLE_REQUIRED' }) },
    addToast: (msg, kind) => toasts.push({ msg, kind }),
    render: () => {},
  });
  assert.equal(toasts[0]?.kind, 'err');
  assert.match(toasts[0]?.msg, /VIDEO_TITLE_REQUIRED/);
  assert.equal(errState.dsV3VideoResult, null);

  // Normal DNA guard must NOT fabricate missing artifacts when no DNA selected
  const guardToasts = [];
  await handleAppClickMiscAction('ds-v3-dna-guard', { dataset: {} }, null, {
    state: {},
    transport: { callTool: async () => { throw new Error('must not call'); } },
    addToast: (msg, kind) => guardToasts.push({ msg, kind }),
    render: () => {},
  });
  assert.equal(guardToasts[0]?.kind, 'err');
});

test('T-615 IMM-08: design-studio-v3-wave4 invokes app_design_system_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createDesignSystemModule()]);
  const res = await reg.invokeTool('app_design_system_action', { action: 'compile_video_shot_plan', videoTitle: 'Тизер студии', videoFormat: 'youtube_16x9' }, {});
  assert.equal(res.ok, true);
  await assert.rejects(
    () => reg.invokeTool('app_design_system_action', { action: 'compile_video_shot_plan', __bogusKey: 1 }, {}),
    /INVALID_TOOL_ARGS/,
  );
});
