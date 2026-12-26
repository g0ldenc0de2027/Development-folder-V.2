import { esc, fmtNum } from '../components.mjs';

const DEFAULT_PHOTO_PRESETS = Object.freeze([
  ['editorial-studio-key', 'Студийный свет'],
  ['architectural-daylight', 'Архитектурный дневной'],
  ['cinematic-lowkey-35mm', 'Кино low-key 35mm'],
  ['product-macro-tactile', 'Предметное макро'],
  ['minimal-zine-print', 'Зин / постер'],
  ['documentary-natural', 'Документальный кадр'],
  ['isometric-industrial-render', '3D без пластика'],
  ['monochrome-silver-gelatin', 'Ч/Б печать'],
]);

const DEFAULT_SOCIAL_FORMATS = Object.freeze([
  ['ig_carousel', 'IG / TG / VK Карусель (1080×1350)'],
  ['reels_cover', 'Reels / Shorts Обложка (1080×1920)'],
  ['youtube_thumb', 'YouTube Превью (1280×720)'],
  ['tg_vk_post', 'Telegram / VK Пост (1200×675)'],
  ['appstore_panorama', 'App Store Панорама (1320×2868)'],
  ['deck_16x9', 'Презентация / PPTX (1920×1080)'],
]);

const DEFAULT_CAROUSEL_PARADIGMS = Object.freeze([
  ['specimen-journal', 'Журнальный образец'],
  ['product-notebook', 'Тетрадь продукта'],
  ['numbered-index', 'Индекс'],
  ['panorama-strip', 'Панорама'],
  ['daily-editorial', 'Газета'],
  ['comparison-cards', 'Сравнение'],
  ['minimal-blank', 'Тихий минимализм'],
  ['data-infographic', 'Инфографика'],
]);

const CLEAN_SVG_SAMPLE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="8" y="8" width="48" height="48" rx="8" fill="#11161C"/><path d="M22 42V22h12c7 0 11 4 11 10s-4 10-11 10H22z" fill="#F3F5F7"/></svg>';

export function renderStudioV3CreativeSection(ds, state) {
  const cw = ds?.studioV3?.creativeWave3 || {};
  const photoPresets = (cw.photoPresets || []).length
    ? cw.photoPresets.map((p) => [p.id, p.title])
    : DEFAULT_PHOTO_PRESETS;
  const socialFormats = (cw.socialFormats || []).length
    ? cw.socialFormats.map((f) => [f.id, f.title])
    : DEFAULT_SOCIAL_FORMATS;
  const paradigms = (cw.carouselParadigms || []).length
    ? cw.carouselParadigms.map((p) => [p.id, p.title])
    : DEFAULT_CAROUSEL_PARADIGMS;

  const photoSubject = state.dsV3PhotoSubject || 'Алюминиевый корпус аудио-интерфейса на бетонном столе';
  const photoPreset = state.dsV3PhotoPreset || 'editorial-studio-key';
  const photoAspect = state.dsV3PhotoAspect || '4:5';
  const photoOut = state.dsV3PhotoResult || null;

  const logoSvg = state.dsV3LogoSvg || CLEAN_SVG_SAMPLE;
  const logoOut = state.dsV3LogoResult || null;

  const socialFormat = state.dsV3SocialFormat || 'ig_carousel';
  const socialParadigm = state.dsV3SocialParadigm || 'specimen-journal';
  const socialTitle = state.dsV3SocialTitle || 'Как собрать единый бренд за вечер';
  const socialOut = state.dsV3SocialResult || null;

  return `
    <div class="sub-box">
      <strong>6. Фото Prompt-as-Code · Лого/SVG Крафт · Соцсети, App Store и Презентации</strong>

      <div class="sub-box">
        <strong>6A. Photo &amp; Image Direction Engine (Prompt-as-Code YAML)</strong>
        <div class="inline-actions">
          <select class="select" id="ds-v3-photo-preset" aria-label="Стиль съёмки">
            ${photoPresets.map(([id, label]) => `<option value="${esc(id)}" ${photoPreset === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
          </select>
          <select class="select" id="ds-v3-photo-aspect" aria-label="Соотношение сторон фото">
            ${['4:5', '1:1', '3:2', '16:9', '9:16'].map((a) => `<option value="${esc(a)}" ${photoAspect === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
          </select>
          <input class="input" id="ds-v3-photo-subject" aria-label="Описание сцены для фото" placeholder="Объект, действие, поверхность..." value="${esc(photoSubject)}" />
          <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-photo-compile">Собрать YAML</button>
        </div>
        ${photoOut?.yamlSpec ? `
          <div class="inline-actions">
            <span class="pill pill-info">Оптика: ${esc(photoOut.optics?.focal_mm || '—')} ${esc(photoOut.optics?.aperture || '')}</span>
            <span class="pill pill-info">Плёнка: ${esc(photoOut.film_color?.stock || '—')}</span>
            <span class="pill ${photoOut.dispatchPlan?.recommendedProvider ? 'pill-ok' : 'pill-warn'}">Роут: ${esc(photoOut.dispatchPlan?.recommendedProvider || '—')} (${esc(photoOut.dispatchPlan?.recommendedStatus || '—')})</span>
          </div>
          ${(photoOut.warnings || []).map((w) => `<div class="section-sub">[WARN] ${esc(w.message)}</div>`).join('')}
          <pre class="code-box mono">${esc(photoOut.yamlSpec)}</pre>` : ''}
      </div>

      <div class="sub-box">
        <strong>6B. Logo &amp; SVG Craft (16px · монохром · прищур · XSS-защита)</strong>
        <textarea class="input ds-snippet-box" id="ds-v3-logo-svg" aria-label="SVG-код логотипа">${esc(logoSvg)}</textarea>
        <div class="inline-actions">
          <button type="button" class="btn btn-sm" data-action="ds-v3-logo-preset" data-preset="clean">Чистый знак</button>
          <button type="button" class="btn btn-sm" data-action="ds-v3-logo-preset" data-preset="bad">Тест на ошибки</button>
          <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-logo-audit">Проверить логотип</button>
        </div>
        ${logoOut ? `
          <div class="inline-actions">
            <span class="pill ${logoOut.ok ? 'pill-ok' : 'pill-danger'}">${logoOut.ok ? 'PASS' : 'FAIL'} · ${fmtNum(logoOut.score || 0)}/100 (${esc(logoOut.grade || 'F')})</span>
            <span class="pill ${logoOut.checks?.security ? 'pill-ok' : 'pill-danger'}">Security</span>
            <span class="pill ${logoOut.checks?.scale16px ? 'pill-ok' : 'pill-warn'}">16px</span>
          </div>
          <div class="section-sub">Mono: ${logoOut.checks?.monochrome ? 'OK' : 'CHECK'} · Squint: ${logoOut.checks?.squintSimplicity ? 'OK' : 'CHECK'} (${fmtNum(logoOut.metrics?.shapeCount || 0)} фигур) · Цветов: ${fmtNum(logoOut.metrics?.colorCount || 0)}</div>
          ${(logoOut.blockers || []).map((b) => `<div class="section-sub">[BLOCKER] ${esc(b.message)}</div>`).join('')}
          ${(logoOut.warnings || []).map((w) => `<div class="section-sub">[WARN] ${esc(w.message)}</div>`).join('')}` : ''}
      </div>

      <div class="sub-box">
        <strong>6C. Social, App Store &amp; Deck Factory (safe-zones · швы панорам · CTA контраст)</strong>
        <div class="inline-actions">
          <select class="select" id="ds-v3-social-format" aria-label="Формат соцсетей или презентации">
            ${socialFormats.map(([id, label]) => `<option value="${esc(id)}" ${socialFormat === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
          </select>
          <select class="select" id="ds-v3-social-paradigm" aria-label="Парадигма карусели">
            ${paradigms.map(([id, label]) => `<option value="${esc(id)}" ${socialParadigm === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
          </select>
          <input class="input" id="ds-v3-social-title" aria-label="Заголовок первого слайда" placeholder="Короткий хук первого экрана..." value="${esc(socialTitle)}" />
          <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-social-build">Собрать пакет</button>
        </div>
        ${socialOut?.validation ? `
          <div class="inline-actions">
            <span class="pill ${socialOut.ok ? 'pill-ok' : 'pill-danger'}">${socialOut.ok ? 'PASS' : 'FAIL'} · ${fmtNum(socialOut.validation.score || 0)}/100</span>
            <span class="pill pill-info">${fmtNum(socialOut.format?.width || 0)}×${fmtNum(socialOut.format?.height || 0)}</span>
            <span class="pill pill-info">CTA ${esc(socialOut.validation.ctaContrast)}:1</span>
          </div>
          <div class="section-sub">Слайдов: ${fmtNum((socialOut.slides || []).length)} · Парадигма: <span class="mono">${esc(socialOut.paradigm?.id || '—')}</span></div>
          ${(socialOut.validation.blockers || []).map((b) => `<div class="section-sub">[BLOCKER] ${esc(b.message)}</div>`).join('')}
          ${(socialOut.validation.warnings || []).map((w) => `<div class="section-sub">[WARN] ${esc(w.message)}</div>`).join('')}
          <div class="cards-grid-compact">
            ${(socialOut.slides || []).map((sl) => `
              <div class="sub-box">
                <div class="section-sub"><strong>Слайд ${fmtNum(sl.index)}</strong> · ${esc(sl.role)}</div>
                <div class="section-sub">${esc(sl.headline)}</div>
              </div>
            `).join('')}
          </div>` : ''}
      </div>
    </div>
  `;
}
