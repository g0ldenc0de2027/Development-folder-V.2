import { esc, fmtNum } from '../components.mjs';

const DEFAULT_VIDEO_FORMATS = Object.freeze([
  ['reels_9x16', 'Reels / Shorts / TikTok (9:16)'],
  ['youtube_16x9', 'YouTube / Promo (16:9)'],
  ['square_1x1', 'Лента / Соцсети (1:1)'],
  ['cinema_21x9', 'Широкоэкранный тизер (21:9)'],
]);

const DEFAULT_SOUND_PROFILES = Object.freeze([
  ['tactile-minimal', 'Тактильный минимал (-14 LUFS)'],
  ['editorial-pulse', 'Редакционный бит (-14 LUFS)'],
  ['cinematic-sub', 'Кино-саб и пространство (-14 LUFS)'],
  ['voice-first-ducked', 'Голос на первом плане (-14 LUFS)'],
]);

export function renderStudioV3VideoSection(ds, state) {
  const vw = ds?.studioV3?.videoWave4 || {};
  const videoFormats = (vw.videoFormats || []).length
    ? vw.videoFormats.map((f) => [f.id, f.title])
    : DEFAULT_VIDEO_FORMATS;
  const soundProfiles = (vw.soundProfiles || []).length
    ? vw.soundProfiles.map((p) => [p.id, p.title])
    : DEFAULT_SOUND_PROFILES;

  const videoTitle = state.dsV3VideoTitle || 'DF Design Studio v3.0 — один код на шесть форматов';
  const videoFormat = state.dsV3VideoFormat || 'reels_9x16';
  const videoBpm = state.dsV3VideoBpm ?? 120;
  const videoDurationSec = state.dsV3VideoDurationSec ?? 15;
  const soundProfile = state.dsV3SoundProfile || 'tactile-minimal';
  const videoOut = state.dsV3VideoResult || null;

  const guardOut = state.dsV3DnaGuardResult || null;

  return `
    <div class="sub-box">
      <strong>7. Video &amp; Shotcraft Engine (motion-dna.json · Beat-Sync · SRT · -14 LUFS)</strong>
      <div class="inline-actions">
        <select class="select" id="ds-v3-video-format" aria-label="Формат видео">
          ${videoFormats.map(([id, label]) => `<option value="${esc(id)}" ${videoFormat === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
        </select>
        <select class="select" id="ds-v3-sound-profile" aria-label="Звуковой профиль">
          ${soundProfiles.map(([id, label]) => `<option value="${esc(id)}" ${soundProfile === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
        </select>
        <input class="input" id="ds-v3-video-bpm" type="number" min="60" max="180" aria-label="Темп BPM" value="${esc(videoBpm)}" />
        <input class="input" id="ds-v3-video-duration" type="number" min="3" max="180" aria-label="Длительность в секундах" value="${esc(videoDurationSec)}" />
      </div>
      <div class="inline-actions">
        <input class="input" id="ds-v3-video-title" aria-label="Название и главный тезис ролика" placeholder="Заголовок ролика..." value="${esc(videoTitle)}" />
        <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-video-compile">Собрать шот-план</button>
      </div>
      ${videoOut?.validation ? `
        <div class="inline-actions">
          <span class="pill ${videoOut.ok ? 'pill-ok' : 'pill-danger'}">${videoOut.ok ? 'PASS' : 'FAIL'} · ${fmtNum(videoOut.validation.score || 0)}/100</span>
          <span class="pill pill-info">${esc(videoOut.totalDurationSec || 0)}s · ${fmtNum(videoOut.totalFrames || 0)} кадров</span>
          <span class="pill ${videoOut.dispatchPlan?.recommendedProvider ? 'pill-ok' : 'pill-warn'}">Роут: ${esc(videoOut.dispatchPlan?.recommendedProvider || '—')}</span>
        </div>
        <div class="section-sub">Audio: ${esc(videoOut.validation.audioStatus || 'needs_media_probe')} · Frames: ${esc(videoOut.validation.frameStatus || 'needs_media_probe')} · Цель громкости: ${esc(videoOut.soundProfile?.targetLufs ?? -14)} LUFS</div>
        ${(videoOut.validation.blockers || []).map((b) => `<div class="section-sub">[BLOCKER] ${esc(b.message)}</div>`).join('')}
        ${(videoOut.validation.warnings || []).map((w) => `<div class="section-sub">[WARN] ${esc(w.message)}</div>`).join('')}
        <div class="cards-grid-compact">
          ${(videoOut.timeline || []).map((shot) => `
            <div class="sub-box">
              <div class="section-sub"><strong>Шот ${fmtNum(shot.index)}</strong> · ${esc(shot.startSec)}–${esc(shot.endSec)}s</div>
              <div class="section-sub mono">${esc(shot.recipeId)}</div>
              <div class="section-sub">${esc(shot.caption || shot.title)}</div>
            </div>
          `).join('')}
        </div>
        ${videoOut.srtText ? `<pre class="code-box mono">${esc(videoOut.srtText)}</pre>` : ''}` : ''}
    </div>

    <div class="sub-box">
      <strong>8. Кросс-модальный Visual DNA Guard (6 форматов: Сайт · ПО · Фото · Видео · Графика · Соцсети)</strong>
      <div class="inline-actions">
        <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-dna-guard">Проверить активные форматы (до 6)</button>
        <button type="button" class="btn btn-sm" data-action="ds-v3-dna-guard-drift">Тест на дрейф DNA</button>
      </div>
      ${guardOut?.perModality ? `
        <div class="inline-actions">
          <span class="pill ${guardOut.ok ? 'pill-ok' : 'pill-danger'}">${guardOut.ok ? 'PASS' : 'FAIL'} · ${fmtNum(guardOut.score || 0)}/100 (${esc(guardOut.grade || 'F')})</span>
          <span class="pill pill-info">Покрытие: ${fmtNum(guardOut.coveragePct || 0)}% (${fmtNum((guardOut.coveredModalities || []).length)}/6)</span>
          <span class="pill ${guardOut.blockers?.length ? 'pill-danger' : 'pill-ok'}">Блокеры: ${fmtNum(guardOut.blockers?.length || 0)}</span>
        </div>
        <div class="cards-grid-compact">
          ${Object.entries(guardOut.perModality).map(([mod, info]) => `
            <div class="sub-box">
              <div class="section-sub"><strong>${esc(mod)}</strong> · ${info.ok ? 'OK' : 'FAIL'}</div>
              <div class="section-sub">ΔRGB: ${info.deltaAccentRgb === null ? '—' : esc(info.deltaAccentRgb)} · WARN: ${fmtNum(info.warningsCount || 0)}</div>
            </div>
          `).join('')}
        </div>
        ${(guardOut.blockers || []).map((b) => `<div class="section-sub">[BLOCKER ${esc(b.modality)}] ${esc(b.message)}</div>`).join('')}
        ${(guardOut.warnings || []).map((w) => `<div class="section-sub">[WARN ${esc(w.modality)}] ${esc(w.message)}</div>`).join('')}` : ''}
    </div>
  `;
}
