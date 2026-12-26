/**
 * DF Design Studio v3.0 (Wave 4, T-573) — Pure L1a Video & Shotcraft Engine
 * and Cross-Modal Visual DNA Guard (all 6 modalities).
 * 100% clean-room original code. Zero IO, zero global/clock/randomness.
 * Allowed imports: `node:crypto` + pure sibling modules.
 */
import crypto from 'node:crypto';
import { contrastRatio, parseColorRgba } from './color-math.mjs';
import { lintCopyAndTypography } from './studio-v3-core.mjs';

export const SCHEMA_MOTION_DNA_V1 = 'design.motion_dna.v1';
export const SCHEMA_VIDEO_PLAN_V1 = 'design.video_shot_plan.v1';
export const SCHEMA_VISUAL_DNA_GUARD_V1 = 'design.visual_dna_guard.v1';

export const VIDEO_ASPECT_FORMATS = Object.freeze([
  Object.freeze({
    id: 'reels_9x16',
    title: 'Reels / Shorts / TikTok (9:16)',
    width: 1080,
    height: 1920,
    fps: 30,
    aspect: '9:16',
    safeZone: Object.freeze({ topPx: 250, rightPx: 140, bottomPx: 250, leftPx: 72 }),
    targetCutRange: Object.freeze([1.5, 2.5]),
    targetLufs: -14,
    maxDurationSec: 60,
  }),
  Object.freeze({
    id: 'youtube_16x9',
    title: 'YouTube / Promo (16:9)',
    width: 1920,
    height: 1080,
    fps: 30,
    aspect: '16:9',
    safeZone: Object.freeze({ topPx: 72, rightPx: 96, bottomPx: 110, leftPx: 96 }),
    targetCutRange: Object.freeze([2.0, 4.0]),
    targetLufs: -14,
    maxDurationSec: 180,
  }),
  Object.freeze({
    id: 'square_1x1',
    title: 'Лента / Соцсети (1:1)',
    width: 1080,
    height: 1080,
    fps: 30,
    aspect: '1:1',
    safeZone: Object.freeze({ topPx: 72, rightPx: 72, bottomPx: 96, leftPx: 72 }),
    targetCutRange: Object.freeze([1.5, 3.0]),
    targetLufs: -14,
    maxDurationSec: 60,
  }),
  Object.freeze({
    id: 'cinema_21x9',
    title: 'Широкоэкранный тизер (21:9)',
    width: 2560,
    height: 1080,
    fps: 24,
    aspect: '21:9',
    safeZone: Object.freeze({ topPx: 60, rightPx: 120, bottomPx: 88, leftPx: 120 }),
    targetCutRange: Object.freeze([2.5, 5.0]),
    targetLufs: -14,
    maxDurationSec: 180,
  }),
]);

export const SHOT_RECIPES = Object.freeze([
  Object.freeze({ id: 'cold-open-hook', title: 'Холодный хук (1-я секунда)', cameraMove: 'punch-in 100→108%', defaultBars: 1, transition: 'hard-cut', purpose: 'hook' }),
  Object.freeze({ id: 'hero-orbital-reveal', title: 'Орбитальный показ объекта', cameraMove: 'slow arc 18deg', defaultBars: 1.5, transition: 'match-cut', purpose: 'reveal' }),
  Object.freeze({ id: 'ui-screen-punch', title: 'Акцент на экране продукта', cameraMove: 'isometric push + focus crop', defaultBars: 1.5, transition: 'whip-pan-light', purpose: 'proof' }),
  Object.freeze({ id: 'macro-material-glint', title: 'Макро-фактура и свет', cameraMove: 'slider lateral drift', defaultBars: 1, transition: 'hard-cut', purpose: 'craft' }),
  Object.freeze({ id: 'split-before-after', title: 'Сплит «До / После»', cameraMove: 'locked tripod + wipe', defaultBars: 1.5, transition: 'mask-wipe', purpose: 'contrast' }),
  Object.freeze({ id: 'kinetic-statement', title: 'Кинетическая строка тезиса', cameraMove: 'baseline locked typography', defaultBars: 1, transition: 'hard-cut', purpose: 'statement' }),
  Object.freeze({ id: 'human-context-cutaway', title: 'Живой контекст использования', cameraMove: 'gentle handheld breathe', defaultBars: 1, transition: 'j-cut', purpose: 'context' }),
  Object.freeze({ id: 'data-pulse-callout', title: 'Цифра / метрика с акцентом', cameraMove: 'micro zoom + rule highlight', defaultBars: 1, transition: 'hard-cut', purpose: 'evidence' }),
  Object.freeze({ id: 'broll-rhythm-montage', title: 'Ритмичный монтаж деталей', cameraMove: 'beat-locked jump cuts', defaultBars: 1, transition: 'beat-cut', purpose: 'momentum' }),
  Object.freeze({ id: 'clean-endcard-cta', title: 'Финальный кадр и CTA', cameraMove: 'static calm hold', defaultBars: 1.5, transition: 'fade-quiet', purpose: 'cta' }),
]);

export const SOUND_DESIGN_PROFILES = Object.freeze([
  Object.freeze({ id: 'tactile-minimal', title: 'Тактильный минимал', targetLufs: -14, truePeakDbtp: -1.0, musicDuckDb: -9, sfxDensity: 'low' }),
  Object.freeze({ id: 'editorial-pulse', title: 'Редакционный бит', targetLufs: -14, truePeakDbtp: -1.0, musicDuckDb: -8, sfxDensity: 'medium' }),
  Object.freeze({ id: 'cinematic-sub', title: 'Кино-саб и пространство', targetLufs: -14, truePeakDbtp: -1.0, musicDuckDb: -10, sfxDensity: 'medium' }),
  Object.freeze({ id: 'voice-first-ducked', title: 'Голос на первом плане', targetLufs: -14, truePeakDbtp: -1.0, musicDuckDb: -14, sfxDensity: 'low' }),
]);

export const VIDEO_PROVIDER_IDS = Object.freeze([
  'minimax-mmx',
  'remotion-ffmpeg',
  'kling-video',
  'runway-gen',
  'google-imagen-veo',
  'elevenlabs-tts',
  'local-flux-video',
]);

const ALL_MODALITIES = Object.freeze(['website', 'software', 'photo', 'video', 'graphics', 'social']);
const DEFAULT_ARC_IDS = Object.freeze([
  'cold-open-hook',
  'hero-orbital-reveal',
  'ui-screen-punch',
  'macro-material-glint',
  'data-pulse-callout',
  'clean-endcard-cta',
]);

const SRT_INDEX_RE = /^\d+$/;
const SRT_TIME_RE = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})$/;

export function computeVideoPlanHash(videoPlan) {
  return sha256Hex(JSON.stringify({
    schema_id: videoPlan?.schema_id || SCHEMA_VIDEO_PLAN_V1,
    title: videoPlan?.title || '',
    format: videoPlan?.format || null,
    soundProfile: videoPlan?.soundProfile || null,
    bpm: videoPlan?.bpm ?? 0,
    totalDurationSec: videoPlan?.totalDurationSec ?? 0,
    totalFrames: videoPlan?.totalFrames ?? 0,
    motionDna: videoPlan?.motionDna || null,
    timeline: Array.isArray(videoPlan?.timeline) ? videoPlan.timeline : [],
    srtText: String(videoPlan?.srtText || ''),
    remotionSpec: videoPlan?.remotionSpec || null,
    ffmpegArgs: videoPlan?.ffmpegArgs || null,
  }));
}

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(String(raw ?? '')).digest('hex');
}

function findVideoFormat(id) {
  return VIDEO_ASPECT_FORMATS.find((f) => f.id === id) || VIDEO_ASPECT_FORMATS[0];
}

function findShotRecipe(id) {
  return SHOT_RECIPES.find((r) => r.id === id) || SHOT_RECIPES[0];
}

function findSoundProfile(id) {
  return SOUND_DESIGN_PROFILES.find((s) => s.id === id) || SOUND_DESIGN_PROFILES[0];
}

function isHex6(val) {
  return /^#[0-9a-f]{6}$/i.test(String(val || '').trim());
}

function roundMs(sec) {
  return Math.max(0, Math.round(Number(sec) * 1000));
}

function roundSec(sec) {
  return Math.round(Number(sec) * 1000) / 1000;
}

function sanitizeCaptionText(raw) {
  const cleaned = String(raw ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= 42) return cleaned;
  const words = cleaned.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    const safeWord = word.length > 42 ? word.slice(0, 42) : word;
    const candidate = current ? `${current} ${safeWord}` : safeWord;
    if (candidate.length <= 42) {
      current = candidate;
    } else {
      if (current) lines.push(current.slice(0, 42));
      if (lines.length >= 2) {
        current = '';
        break;
      }
      current = safeWord;
    }
  }
  if (current && lines.length < 2) lines.push(current.slice(0, 42));
  return lines.slice(0, 2).join('\n');
}

export function formatSrtTimestamp(ms) {
  const safe = Math.max(0, Math.floor(Number.isFinite(Number(ms)) ? Number(ms) : 0));
  const hours = Math.floor(safe / 3_600_000);
  const mins = Math.floor((safe % 3_600_000) / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(millis)}`;
}

export function buildSrtCaptions(timeline = []) {
  if (!Array.isArray(timeline) || timeline.length === 0) return '';
  const blocks = [];
  let prevEndMs = 0;
  let index = 1;
  for (const shot of timeline) {
    const caption = sanitizeCaptionText(shot?.caption || shot?.headline || '');
    if (!caption) continue;
    const rawStart = roundMs(shot?.startSec ?? 0);
    const rawEnd = roundMs(shot?.endSec ?? (Number(shot?.startSec ?? 0) + Number(shot?.durationSec ?? 0)));
    const startMs = Math.max(prevEndMs, rawStart);
    const endMs = Math.max(startMs + 250, rawEnd);
    prevEndMs = endMs;
    blocks.push(`${index}\n${formatSrtTimestamp(startMs)} --> ${formatSrtTimestamp(endMs)}\n${caption}`);
    index += 1;
  }
  return blocks.length ? `${blocks.join('\n\n')}\n` : '';
}

function parseSrtCues(srtText = '') {
  const raw = String(srtText || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return { cues: [], malformed: false };
  const chunks = raw.split(/\n{2,}/);
  const cues = [];
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    if (lines.length < 3) return { cues, malformed: true };
    if (!SRT_INDEX_RE.test(lines[0].trim())) return { cues, malformed: true };
    const m = SRT_TIME_RE.exec(lines[1].trim());
    if (!m) return { cues, malformed: true };
    const h1 = Number(m[1]), m1 = Number(m[2]), s1 = Number(m[3]), ms1 = Number(m[4]);
    const h2 = Number(m[5]), m2 = Number(m[6]), s2 = Number(m[7]), ms2 = Number(m[8]);
    if (m1 >= 60 || s1 >= 60 || m2 >= 60 || s2 >= 60) return { cues, malformed: true };
    const bodyLines = lines.slice(2);
    if (bodyLines.length === 0 || bodyLines.every((l) => !l.trim())) return { cues, malformed: true };
    if (bodyLines.some((l) => l.includes('-->'))) return { cues, malformed: true };
    const startMs = ((h1 * 3600 + m1 * 60 + s1) * 1000) + ms1;
    const endMs = ((h2 * 3600 + m2 * 60 + s2) * 1000) + ms2;
    cues.push({ startMs, endMs });
  }
  return { cues, malformed: false };
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function isBoxUnsafe(box, fmt) {
  if (!box || typeof box !== 'object' || Array.isArray(box)) return true;
  const x = Number(box.x);
  const y = Number(box.y);
  const w = Number(box.w);
  const h = Number(box.h);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0 || x < 0 || y < 0) return true;
  if (x + w > fmt.width || y + h > fmt.height) return true;
  const sz = fmt.safeZone;
  const zones = [
    { x: 0, y: 0, w: fmt.width, h: sz.topPx },
    { x: 0, y: fmt.height - sz.bottomPx, w: fmt.width, h: sz.bottomPx },
    { x: 0, y: 0, w: sz.leftPx, h: fmt.height },
    { x: fmt.width - sz.rightPx, y: 0, w: sz.rightPx, h: fmt.height },
  ];
  return zones.some((z) => rectsOverlap({ x, y, w, h }, z));
}

function gradeFromScore(score) {
  if (score >= 92) return 'A';
  if (score >= 82) return 'B';
  if (score >= 68) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}

export function validateVideoShotPlan({
  formatId = 'reels_9x16',
  timeline = [],
  motionDna = null,
  srtText = '',
  audioStats = null,
  frameStats = null,
  locale = 'ru',
} = {}) {
  const fmt = findVideoFormat(formatId);
  const blockers = [];
  const warnings = [];
  const shots = Array.isArray(timeline) ? timeline : [];
  const isShortSocial = fmt.id === 'reels_9x16' || fmt.id === 'square_1x1';

  if (shots.length === 0) {
    blockers.push({ id: 'VID-EMPTY-TIMELINE', message: 'Таймлайн пуст: нужен хотя бы один шот.' });
  }

  shots.forEach((shot, idx) => {
    const dur = Number(shot?.durationSec);
    if (!Number.isFinite(dur) || dur <= 0) {
      blockers.push({ id: 'VID-INVALID-DURATION', shotIndex: idx + 1, message: `Шот ${idx + 1}: некорректная длительность.` });
      return;
    }
    if (dur < 0.35) {
      blockers.push({ id: 'VID-FLASH-SEIZURE', shotIndex: idx + 1, message: `Шот ${idx + 1} (${dur}s) короче 0.35s (риск вспышек WCAG 2.3.1).` });
    }
    if (idx === 0 && isShortSocial) {
      if (dur > 4.5) {
        blockers.push({ id: 'VID-HOOK-SLOW', shotIndex: 1, message: `Первый шот (${dur}s) длиннее 4.5s для ${fmt.id}: потеря хука.` });
      } else if (dur > 3.0) {
        warnings.push({ id: 'VID-HOOK-SLOW', shotIndex: 1, message: `Первый шот (${dur}s) медленнее ориентира 3.0s для ${fmt.id}.` });
      }
    }
    if (dur > fmt.targetCutRange[1] * 2) {
      warnings.push({ id: 'VID-CUT-STAGNANT', shotIndex: idx + 1, message: `Шот ${idx + 1} (${dur}s) дольше ${fmt.targetCutRange[1] * 2}s: риск просадки темпа.` });
    }
    if (shot?.overlayBox !== undefined && shot?.overlayBox !== null && isBoxUnsafe(shot.overlayBox, fmt)) {
      blockers.push({ id: 'VID-SAFEZONE-OVERLAP', shotIndex: idx + 1, message: `Шот ${idx + 1}: оверлей пересекает safe-zone или задан некорректно для ${fmt.id}.` });
    }
    const text = String(shot?.caption || shot?.headline || '').trim();
    if (text) {
      const lint = lintCopyAndTypography(text, { locale, surfaceMode: 'persuade', role: idx === 0 ? 'hero' : 'headline' });
      const slopHits = (lint.findings || []).filter((f) => ['P1', 'P2', 'P3'].includes(f.severity));
      if (slopHits.length > 0) {
        warnings.push({ id: 'VID-COPY-SLOP', shotIndex: idx + 1, message: `Шот ${idx + 1}: ${slopHits[0].message}` });
      }
    }
  });

  if (motionDna?.reduced_motion_fallback === false) {
    blockers.push({ id: 'VID-REDUCED-MOTION', message: 'Отключение reduced_motion_fallback в motion-dna.json запрещено.' });
  }

  // SRT monotonicity and overlap check
  const parsedSrt = parseSrtCues(srtText);
  if (parsedSrt.malformed) {
    blockers.push({ id: 'VID-CAPTION-OVERLAP', message: 'SRT-субтитры повреждены или не соответствуют формату HH:MM:SS,mmm.' });
  } else {
    let prevEnd = -1;
    for (let i = 0; i < parsedSrt.cues.length; i += 1) {
      const cue = parsedSrt.cues[i];
      if (cue.endMs <= cue.startMs || cue.startMs < prevEnd) {
        blockers.push({ id: 'VID-CAPTION-OVERLAP', cueIndex: i + 1, message: `SRT-титр ${i + 1}: пересечение или обратный интервал времени.` });
      }
      prevEnd = Math.max(prevEnd, cue.endMs);
    }
  }

  const totalDur = shots.reduce((acc, s) => acc + (Number.isFinite(Number(s?.durationSec)) && Number(s.durationSec) > 0 ? Number(s.durationSec) : 0), 0);
  if (totalDur > fmt.maxDurationSec) {
    blockers.push({ id: 'VID-DURATION-EXCEEDED', message: `Общая длительность (${roundSec(totalDur)}s) превышает лимит формата ${fmt.id} (${fmt.maxDurationSec}s).` });
  }

  // Honest media probe checks (never fake PASS when unmeasured or malformed)
  const hasAudioInput = Boolean(audioStats && typeof audioStats === 'object' && !Array.isArray(audioStats));
  let measuredAudio = false;
  let audioOk = true;
  let audioStatus = 'needs_media_probe';
  if (hasAudioInput) {
    const hasLufsKey = Object.prototype.hasOwnProperty.call(audioStats, 'integratedLufs');
    const lufs = Number(audioStats.integratedLufs);
    const hasPeakKey = Object.prototype.hasOwnProperty.call(audioStats, 'truePeakDbtp') && audioStats.truePeakDbtp !== undefined;
    const peak = Number(audioStats.truePeakDbtp);
    if (!hasLufsKey || !Number.isFinite(lufs)) {
      audioOk = false;
      audioStatus = 'invalid_probe';
      blockers.push({ id: 'VID-LOUDNESS-LUFS', message: 'Некорректное или отсутствующее значение integratedLufs в audioStats.' });
    } else {
      measuredAudio = true;
      if (lufs < -16 || lufs > -12) {
        audioOk = false;
        blockers.push({ id: 'VID-LOUDNESS-LUFS', message: `Громкость ${String(audioStats.integratedLufs)} LUFS вне окна -16..-12 LUFS (цель -14 LUFS).` });
      }
      if (hasPeakKey && !Number.isFinite(peak)) {
        audioOk = false;
        measuredAudio = false;
        audioStatus = 'invalid_probe';
        blockers.push({ id: 'VID-TRUE-PEAK', message: 'Некорректное значение truePeakDbtp в audioStats.' });
      } else if (hasPeakKey && peak > -1.0) {
        audioOk = false;
        blockers.push({ id: 'VID-TRUE-PEAK', message: `True Peak ${String(audioStats.truePeakDbtp)} dBTP превышает лимит -1.0 dBTP.` });
      }
      if (audioStatus !== 'invalid_probe') audioStatus = audioOk ? 'pass' : 'fail';
    }
  }

  const hasFrameInput = Boolean(frameStats && typeof frameStats === 'object' && !Array.isArray(frameStats));
  let measuredFrames = false;
  let framesOk = true;
  let frameStatus = 'needs_media_probe';
  if (hasFrameInput) {
    const hasBlack = Object.prototype.hasOwnProperty.call(frameStats, 'blackFrameCount') && frameStats.blackFrameCount !== undefined;
    const hasFrozen = Object.prototype.hasOwnProperty.call(frameStats, 'frozenFrameCount') && frameStats.frozenFrameCount !== undefined;
    const blackRaw = hasBlack ? Number(frameStats.blackFrameCount) : 0;
    const frozenRaw = hasFrozen ? Number(frameStats.frozenFrameCount) : 0;
    const validBlack = !hasBlack || (Number.isInteger(blackRaw) && blackRaw >= 0);
    const validFrozen = !hasFrozen || (Number.isInteger(frozenRaw) && frozenRaw >= 0);
    if ((!hasBlack && !hasFrozen) || !validBlack || !validFrozen) {
      framesOk = false;
      frameStatus = 'invalid_probe';
      blockers.push({ id: 'VID-FRAME-STATS-INVALID', message: 'frameStats должен содержать неотрицательные целые blackFrameCount и/или frozenFrameCount.' });
    } else {
      measuredFrames = true;
      if (blackRaw > 0 || frozenRaw > 0) {
        framesOk = false;
        blockers.push({
          id: 'VID-BLACK-FROZEN-FRAMES',
          message: `Обнаружены дефекты кадров: black=${blackRaw}, frozen=${frozenRaw}.`,
        });
      }
      frameStatus = framesOk ? 'pass' : 'fail';
    }
  }

  const score = Math.max(0, Math.min(100, 100 - blockers.length * 22 - warnings.length * 6));
  return {
    ok: blockers.length === 0,
    score,
    grade: gradeFromScore(score),
    blockers,
    warnings,
    measuredAudio,
    measuredFrames,
    audioStatus,
    frameStatus,
  };
}

function buildAutoShots(title, beatSec, targetDurationSec, format) {
  const shotCount = Math.min(16, Math.max(DEFAULT_ARC_IDS.length, Math.ceil(targetDurationSec / Math.max(2.0, format.targetCutRange[1]))));
  const arc = [];
  for (let i = 0; i < shotCount; i += 1) {
    if (i === 0) arc.push('cold-open-hook');
    else if (i === shotCount - 1) arc.push('clean-endcard-cta');
    else arc.push(DEFAULT_ARC_IDS[1 + ((i - 1) % (DEFAULT_ARC_IDS.length - 2))]);
  }
  const perShotRaw = targetDurationSec / shotCount;
  const snapped = Math.max(0.5, Math.round(perShotRaw / beatSec) * beatSec);
  const maxAllowedShot = Math.min(format.maxDurationSec / shotCount, Math.max(format.targetCutRange[1] * 2.5, targetDurationSec / shotCount + 1));
  const captions = [
    title,
    'Один бренд-код — шесть форматов',
    'Реальный рендер и 8 ширин',
    'Оптика, свет и фактура',
    '10.0/10 без визуального шума',
    'Открыть DF Design Studio',
  ];
  let remaining = targetDurationSec;
  return arc.map((recipeId, idx) => {
    const isLast = idx === arc.length - 1;
    const raw = isLast ? Math.max(0.5, remaining) : Math.min(maxAllowedShot, snapped);
    const dur = roundSec(Math.min(Math.max(0.5, raw), Math.max(0.5, remaining - (arc.length - idx - 1) * 0.5)));
    remaining = roundSec(Math.max(0, remaining - dur));
    return {
      recipeId,
      durationSec: dur,
      caption: captions[idx % captions.length] || title,
    };
  });
}

export function compileVideoShotPlan({
  dna = null,
  title = '',
  formatId = 'reels_9x16',
  bpm = 120,
  targetDurationSec = 15,
  shots = [],
  soundProfileId = 'tactile-minimal',
  locale = 'ru',
  seed = '',
} = {}) {
  const cleanTitle = String(title ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
  if (!cleanTitle) return { ok: false, error: 'VIDEO_TITLE_REQUIRED' };

  const safeBpm = Number(bpm);
  if (!Number.isFinite(safeBpm) || safeBpm < 60 || safeBpm > 180) {
    return { ok: false, error: 'VIDEO_INVALID_BPM' };
  }
  const safeTargetDur = Number(targetDurationSec);
  if (!Number.isFinite(safeTargetDur) || safeTargetDur < 3 || safeTargetDur > 180) {
    return { ok: false, error: 'VIDEO_INVALID_DURATION' };
  }
  if (!Array.isArray(shots)) return { ok: false, error: 'VIDEO_INVALID_SHOTS' };
  if (shots.length > 16) return { ok: false, error: 'VIDEO_SHOT_LIMIT_EXCEEDED' };

  const fmt = findVideoFormat(formatId);
  if (safeTargetDur > fmt.maxDurationSec) {
    return { ok: false, error: 'VIDEO_DURATION_EXCEEDS_FORMAT' };
  }
  const sound = findSoundProfile(soundProfileId);
  const beatSec = 60 / safeBpm;
  const sourceShots = shots.length > 0 ? shots : buildAutoShots(cleanTitle, beatSec, safeTargetDur, fmt);

  const timeline = [];
  let cursorSec = 0;
  let cursorFrame = 0;
  for (let i = 0; i < sourceShots.length; i += 1) {
    const raw = sourceShots[i] || {};
    const dur = Number(raw.durationSec);
    if (!Number.isFinite(dur) || dur <= 0) {
      return { ok: false, error: 'VIDEO_INVALID_SHOT_DURATION' };
    }
    const recipe = findShotRecipe(raw.recipeId);
    const startSec = roundSec(cursorSec);
    const endSec = roundSec(cursorSec + dur);
    const startFrame = cursorFrame;
    const endFrame = Math.max(startFrame + 1, Math.round(endSec * fmt.fps));
    const durationInFrames = endFrame - startFrame;
    timeline.push({
      index: i + 1,
      recipeId: recipe.id,
      title: recipe.title,
      cameraMove: recipe.cameraMove,
      transition: raw.transition || recipe.transition,
      purpose: recipe.purpose,
      startSec,
      endSec,
      durationSec: roundSec(dur),
      startFrame,
      durationInFrames,
      beatStart: roundSec(startSec / beatSec),
      caption: sanitizeCaptionText(raw.caption || raw.headline || cleanTitle).replace(/\n/g, ' '),
      ...(raw.overlayBox !== undefined && raw.overlayBox !== null ? { overlayBox: raw.overlayBox } : {}),
    });
    cursorSec = endSec;
    cursorFrame = endFrame;
  }

  const totalDurationSec = roundSec(cursorSec);
  const totalFrames = Math.max(1, cursorFrame);

  const surfaceHex = isHex6(dna?.axes?.color?.surface_hex) ? String(dna.axes.color.surface_hex).toUpperCase() : '#11161C';
  const inkHex = isHex6(dna?.axes?.color?.ink_hex) ? String(dna.axes.color.ink_hex).toUpperCase() : '#F3F5F7';
  const accentHex = isHex6(dna?.axes?.color?.accent_hex) ? String(dna.axes.color.accent_hex).toUpperCase() : '#2563EB';
  const displayFont = String(dna?.axes?.typography?.display_family || 'Manrope').trim().slice(0, 80);

  const motionDna = {
    schema_id: SCHEMA_MOTION_DNA_V1,
    project_id: String(dna?.project_id || 'studio-product').slice(0, 80),
    format_id: fmt.id,
    fps: fmt.fps,
    bpm: safeBpm,
    beat_sec: roundSec(beatSec),
    easing: String(dna?.motion_dna?.easing || 'cubic-bezier(0.16, 1, 0.3, 1)'),
    enter_ms: Number(dna?.motion_dna?.enter_ms ?? 320),
    exit_ms: Number(dna?.motion_dna?.exit_ms ?? 200),
    reduced_motion_fallback: dna?.motion_dna?.reduced_motion_fallback !== false,
    target_lufs: sound.targetLufs,
    true_peak_dbtp: sound.truePeakDbtp,
    sound_profile: sound.id,
    palette: { surface_hex: surfaceHex, ink_hex: inkHex, accent_hex: accentHex },
    typography: { display_family: displayFont },
  };

  const srtText = buildSrtCaptions(timeline);
  const validation = validateVideoShotPlan({
    formatId: fmt.id,
    timeline,
    motionDna,
    srtText,
    locale,
  });

  const remotionSpec = {
    id: `df-${fmt.id}`,
    width: fmt.width,
    height: fmt.height,
    fps: fmt.fps,
    durationInFrames: totalFrames,
    motionDna,
    shots: timeline,
  };

  // Safe argv arrays only — zero shell string interpolation.
  const ffmpegArgs = {
    loudnorm: ['-i', 'input.mp4', '-af', `loudnorm=I=${sound.targetLufs}:TP=${sound.truePeakDbtp}:LRA=11`, '-c:v', 'copy', 'output.mp4'],
    contactSheet: ['-i', 'input.mp4', '-vf', 'fps=1,scale=320:-1,tile=4x4', '-frames:v', '1', 'contact-sheet.png'],
  };

  const providerPayloads = {
    'minimax-mmx': {
      mode: 'argv',
      argv: ['video', 'generate', '--prompt', `${cleanTitle} (${fmt.aspect})`, '--duration', String(Math.round(totalDurationSec)), '--resolution', `${fmt.width}x${fmt.height}`],
    },
    'remotion-ffmpeg': {
      compositionId: remotionSpec.id,
      durationInFrames: totalFrames,
      fps: fmt.fps,
      ffmpegLoudnormArgv: ffmpegArgs.loudnorm,
      ffmpegContactSheetArgv: ffmpegArgs.contactSheet,
    },
    'kling-video': {
      endpoint_slot: 'kling-v2',
      aspect_ratio: fmt.aspect,
      duration_sec: Math.round(totalDurationSec),
      prompt: cleanTitle,
      seed: String(seed || ''),
    },
    'runway-gen': {
      model: 'gen4_turbo',
      ratio: `${fmt.width}:${fmt.height}`,
      duration_sec: Math.min(10, Math.max(5, Math.round(totalDurationSec))),
      promptText: cleanTitle,
    },
    'google-imagen-veo': {
      model: 'veo-2',
      aspectRatio: fmt.aspect,
      durationSeconds: Math.min(8, Math.max(5, Math.round(totalDurationSec))),
      prompt: cleanTitle,
    },
    'elevenlabs-tts': {
      model_id: 'eleven_multilingual_v2',
      target_lufs: sound.targetLufs,
      duck_db: sound.musicDuckDb,
      script: timeline.map((s) => s.caption).filter(Boolean).join(' '),
    },
    'local-flux-video': {
      backend: 'wan-ltx-local-slot',
      width: fmt.width,
      height: fmt.height,
      fps: fmt.fps,
      frames: totalFrames,
      prompt: cleanTitle,
    },
  };

  const planPayload = {
    schema_id: SCHEMA_VIDEO_PLAN_V1,
    title: cleanTitle,
    format: fmt,
    soundProfile: sound,
    bpm: safeBpm,
    totalDurationSec,
    totalFrames,
    motionDna,
    timeline,
    srtText,
    remotionSpec,
    ffmpegArgs,
  };
  const planHash = computeVideoPlanHash(planPayload);

  return {
    ok: validation.ok,
    ...planPayload,
    providerPayloads,
    validation,
    planHash,
  };
}

function rgbDistance(hexA, hexB) {
  const [r1, g1, b1] = parseColorRgba(hexA);
  const [r2, g2, b2] = parseColorRgba(hexB);
  return Math.round(Math.hypot(r1 - r2, g1 - g2, b1 - b2) * 100) / 100;
}

function isDarkColorHex(hex) {
  const [r, g, b] = parseColorRgba(hex);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma < 128;
}

/**
 * Cross-Modal Visual DNA Guard: detects drift in color, contrast, typography,
 * motion policy, photo slop, and logo quality across all 6 modalities.
 */
export function auditCrossModalVisualDna({ masterDna = null, artifacts = null } = {}) {
  if (!masterDna || typeof masterDna !== 'object' || Array.isArray(masterDna)) {
    return { ok: false, error: 'VISUAL_DNA_MASTER_REQUIRED' };
  }
  if (!artifacts || typeof artifacts !== 'object' || Array.isArray(artifacts)) {
    return { ok: false, error: 'VISUAL_DNA_ARTIFACTS_REQUIRED' };
  }

  const rawSurface = masterDna?.axes?.color?.surface_hex;
  const rawInk = masterDna?.axes?.color?.ink_hex;
  const rawAccent = masterDna?.axes?.color?.accent_hex;
  if (!isHex6(rawSurface) || !isHex6(rawInk) || !isHex6(rawAccent)) {
    return { ok: false, error: 'VISUAL_DNA_MASTER_INCOMPLETE' };
  }

  const RECOGNIZED_ARTIFACT_KEYS = ['surfaceHex', 'inkHex', 'accentHex', 'displayFont', 'easing', 'scrollStory', 'reducedMotionFallback', 'ctaContrast', 'warnings', 'grainPct', 'logoAuditOk', 'colors'];
  const coveredModalities = ALL_MODALITIES.filter((m) => {
    const art = artifacts[m];
    if (!art || typeof art !== 'object' || Array.isArray(art)) return false;
    return RECOGNIZED_ARTIFACT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(art, k) && art[k] !== undefined);
  });
  if (coveredModalities.length === 0) {
    return { ok: false, error: 'VISUAL_DNA_ARTIFACTS_REQUIRED' };
  }
  const missingModalities = ALL_MODALITIES.filter((m) => !coveredModalities.includes(m));

  const masterSurface = String(rawSurface).toUpperCase();
  const masterInk = String(rawInk).toUpperCase();
  const masterAccent = String(rawAccent).toUpperCase();
  const masterFont = String(masterDna?.axes?.typography?.display_family || 'Manrope').trim();
  const masterEasing = String(masterDna?.motion_dna?.easing || 'cubic-bezier(0.16, 1, 0.3, 1)').trim();
  const masterDark = isDarkColorHex(masterSurface);

  const blockers = [];
  const warnings = [];
  const perModality = {};

  for (const mod of coveredModalities) {
    const art = artifacts[mod];
    const modBlockers = [];
    const modWarnings = [];
    let deltaAccent = null;

    if (art.accentHex !== undefined) {
      if (!isHex6(art.accentHex)) {
        modBlockers.push({ id: 'DNA-INVALID-COLOR', modality: mod, message: `Некорректный hex-код акцента: "${String(art.accentHex)}".` });
      } else {
        deltaAccent = rgbDistance(masterAccent, art.accentHex);
        if (deltaAccent > 95) {
          modBlockers.push({ id: 'DNA-COLOR-DRIFT', modality: mod, message: `Сильный уход акцента ${art.accentHex} от мастер-цвета ${masterAccent} (ΔRGB=${deltaAccent}).` });
        } else if (deltaAccent > 45) {
          modWarnings.push({ id: 'DNA-COLOR-DRIFT', modality: mod, message: `Заметный сдвиг акцента ${art.accentHex} от ${masterAccent} (ΔRGB=${deltaAccent}).` });
        }
      }
    }

    if (art.surfaceHex !== undefined) {
      if (!isHex6(art.surfaceHex)) {
        modBlockers.push({ id: 'DNA-INVALID-COLOR', modality: mod, message: `Некорректный hex-код фона: "${String(art.surfaceHex)}".` });
      } else if (isDarkColorHex(art.surfaceHex) !== masterDark && art.allowPolarityShift !== true) {
        modWarnings.push({ id: 'DNA-COLOR-DRIFT', modality: mod, message: `Инверсия полярности фона (${art.surfaceHex}) относительно мастера (${masterSurface}).` });
      }
    }

    if (art.inkHex !== undefined && !isHex6(art.inkHex)) {
      modBlockers.push({ id: 'DNA-INVALID-COLOR', modality: mod, message: `Некорректный hex-код текста: "${String(art.inkHex)}".` });
    }

    if (isHex6(art.inkHex) && isHex6(art.surfaceHex)) {
      const cr = Math.round(contrastRatio(art.inkHex, art.surfaceHex) * 100) / 100;
      if (cr < 4.5) {
        modBlockers.push({ id: 'DNA-CONTRAST-REGRESSION', modality: mod, message: `Контраст текста ${cr}:1 ниже порога WCAG 4.5:1.` });
      }
    }
    if (art.ctaContrast !== undefined) {
      const ctaCr = Number(art.ctaContrast);
      if (!Number.isFinite(ctaCr) || ctaCr < 4.5) {
        modBlockers.push({ id: 'DNA-CONTRAST-REGRESSION', modality: mod, message: `Контраст CTA (${String(art.ctaContrast)}) ниже 4.5:1.` });
      }
    }

    if (['website', 'software', 'social', 'video'].includes(mod) && art.displayFont) {
      if (String(art.displayFont).trim().toLowerCase() !== masterFont.toLowerCase()) {
        modWarnings.push({ id: 'DNA-FONT-DRIFT', modality: mod, message: `Шрифт "${String(art.displayFont)}" отличается от мастера "${masterFont}".` });
      }
    }

    if (mod === 'software' && art.scrollStory === true) {
      modBlockers.push({ id: 'DNA-MOTION-DRIFT', modality: mod, message: 'В программном интерфейсе (software) запрещён scrollStory.' });
    }
    if (art.reducedMotionFallback === false) {
      modBlockers.push({ id: 'DNA-MOTION-DRIFT', modality: mod, message: 'Отключён reducedMotionFallback.' });
    }
    if (art.easing && String(art.easing).trim() !== masterEasing) {
      modWarnings.push({ id: 'DNA-MOTION-DRIFT', modality: mod, message: `Easing "${String(art.easing)}" не совпадает с мастер-кривой.` });
    }

    if (mod === 'photo') {
      const hasSlop = Array.isArray(art.warnings) && art.warnings.some((w) => String(w?.id || w) === 'PHOTO-SLOP-TERM');
      if (hasSlop) {
        modWarnings.push({ id: 'DNA-PHOTO-SLOP', modality: mod, message: 'В фото-промпте обнаружены AI-слоп термины (PHOTO-SLOP-TERM).' });
      }
      if (art.grainPct !== undefined && Number(art.grainPct) > 6) {
        modWarnings.push({ id: 'DNA-PHOTO-SLOP', modality: mod, message: `Зерно ${Number(art.grainPct)}% превышает чистый потолок 6%.` });
      }
    }

    if (mod === 'graphics') {
      if (art.logoAuditOk === false) {
        modBlockers.push({ id: 'DNA-LOGO-GATE', modality: mod, message: 'Логотип не прошёл обязательный аудит (16px / монохром / XSS).' });
      }
      if (Array.isArray(art.colors) && art.colors.length > 4) {
        modWarnings.push({ id: 'DNA-LOGO-GATE', modality: mod, message: `В логотипе/графике ${art.colors.length} цветов (ориентир <= 4).` });
      }
    }

    blockers.push(...modBlockers);
    warnings.push(...modWarnings);
    perModality[mod] = {
      ok: modBlockers.length === 0,
      deltaAccentRgb: deltaAccent,
      blockersCount: modBlockers.length,
      warningsCount: modWarnings.length,
      blockers: modBlockers,
      warnings: modWarnings,
    };
  }

  const coveragePct = Math.round((coveredModalities.length / ALL_MODALITIES.length) * 100);
  const score = Math.max(0, Math.min(100, 100 - blockers.length * 22 - warnings.length * 7));
  const guardHash = sha256Hex(JSON.stringify({ masterSurface, masterInk, masterAccent, masterFont, masterEasing, perModality }));

  return {
    ok: blockers.length === 0,
    schema_id: SCHEMA_VISUAL_DNA_GUARD_V1,
    score,
    grade: gradeFromScore(score),
    coveredModalities,
    missingModalities,
    coveragePct,
    masterAnchors: {
      surfaceHex: masterSurface,
      inkHex: masterInk,
      accentHex: masterAccent,
      displayFont: masterFont,
      easing: masterEasing,
    },
    perModality,
    blockers,
    warnings,
    guardHash,
  };
}
