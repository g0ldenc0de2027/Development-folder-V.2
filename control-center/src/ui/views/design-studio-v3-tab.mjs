import { esc, fmtNum } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { renderStudioV3CreativeSection } from './design-studio-v3-creative.mjs';
import { renderStudioV3VideoSection } from './design-studio-v3-video.mjs';

const MODALITY_LABELS = Object.freeze([
  ['website', 'Сайты'],
  ['software', 'Программы'],
  ['photo', 'Фото'],
  ['video', 'Видео'],
  ['graphics', 'Графика и лого'],
  ['social', 'Соцсети и PPTX'],
]);

const SURFACE_MODE_LABELS = Object.freeze([
  ['persuade', 'Persuade (продажа)'],
  ['operate', 'Operate (инструмент)'],
  ['read', 'Read (чтение)'],
  ['experience', 'Experience (шоукейс)'],
]);

const PROVIDER_STATUS_PILL = Object.freeze({
  ready: 'pill-ok',
  host_tool: 'pill-info',
  configured_unverified: 'pill-info',
  not_configured: 'pill-warn',
  missing_binary: 'pill-danger',
  planned_local: 'pill-info',
});

const PROVIDER_STATUS_LABEL = Object.freeze({
  ready: 'Готов',
  host_tool: 'Хост-инструмент',
  configured_unverified: 'Задан (не проверен)',
  not_configured: 'Слот ключа',
  missing_binary: 'Нет бинарника',
  planned_local: 'Локальный слот',
});

export function renderStudioV3Subtab(ds, state) {
  const v3 = ds?.studioV3 || {};
  const modality = state.dsV3Modality || 'website';
  const surfaceMode = state.dsV3SurfaceMode || 'persuade';
  const domain = state.dsV3Domain || 'editorial product studio';
  const deal = state.dsV3DealResult || null;
  const concepts = deal?.concepts || [];
  const previews = deal?.previews || [];
  const selectedIdx = Math.max(0, Math.min(Math.max(0, concepts.length - 1), Number(state.dsV3SelectedIdx ?? 0)));
  const activeDna = state.dsV3ActiveDna || concepts[selectedIdx] || null;
  const projectId = state.dsV3ProjectId || 'studio-product';
  const steeringVerbs = v3.steeringVerbs || ['bolder', 'quieter', 'distill', 'clarify', 'colorize', 'typeset', 'animate', 'delight', 'harden', 'polish', 'critique'];
  const steeringOut = state.dsV3SteeringResult || null;
  const copyLocale = state.dsV3CopyLocale || 'ru';
  const copyText = state.dsV3CopyText || 'Собрать сайт, фотосет и 8 слайдов для соцсетей из одного бренд-кода за вечер.';
  const copyRep = state.dsV3CopyResult || null;
  const providers = v3.mediaProviders || { total: 0, ready: 0, items: [] };
  const recentLooks = v3.recentLooks || [];
  const ledgerErr = v3.lookLedgerError || '';
  const undoAvailable = Boolean(state.dsV3UndoPatch && activeDna);
  const cdpInfo = v3.cdpVisualGate || { browserFound: false, browserName: 'none', widthsQuick: 3, widthsFull: 8 };
  const vgHtml = state.dsV3VgHtml || '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:sans-serif;font-size:16px}main{padding:24px}h1{font-size:44px;margin:0 0 12px}.btn-primary{display:inline-block;padding:12px 20px;min-height:44px;border:1px solid currentColor}.btn-primary:focus{outline:2px solid currentColor}</style></head><body><main><h1>Соберите бренд из одного кода</h1><p>Шесть форматов без шаблонов.</p><button class="btn-primary" type="button">Запустить проверку</button></main></body></html>';
  const vgMatrix = state.dsV3VgMatrix || 'quick';
  const vgReport = state.dsV3VgReport || null;
  const vgBlind = state.dsV3BlindReview || null;
  const vgReviewer = state.dsV3ReviewerProvider || 'workbuddy';

  return `
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">${dfIcon('sparkles', { size: 14 })} Студия v3.0: 6 форматов · 16 материалов × 21 макроструктура</div>
        <div class="inline-actions">
          <span class="pill ${ledgerErr ? 'pill-danger' : 'pill-info'}">Look Ledger: ${ledgerErr ? 'ERR' : fmtNum(v3.lookLedgerCount || 0)}</span>
          <span class="pill ${providers.ready > 0 ? 'pill-ok' : 'pill-warn'}">Медиа готовы: ${fmtNum(providers.ready || 0)}/${fmtNum(providers.total || 0)}</span>
        </div>
      </div>
      <div class="panel-body ds-studio-panel">
        ${ledgerErr ? `<div class="sub-box"><strong>Ошибка чтения Look Ledger:</strong> <span class="mono">${esc(ledgerErr)}</span></div>` : ''}
        <div class="sub-box">
          <strong>1. Подбор направлений (6 кандидатов → 3 контрастных без повторов)</strong>
          <div class="inline-actions">
            <input class="input" id="ds-v3-project-id" aria-label="ID проекта для Look Ledger" placeholder="ID проекта (напр. coffee-msk)" value="${esc(projectId)}" />
            <select class="select" id="ds-v3-modality" aria-label="Формат проекта">
              ${MODALITY_LABELS.map(([id, label]) => `<option value="${esc(id)}" ${modality === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
            </select>
            <select class="select" id="ds-v3-surface-mode" aria-label="Режим поверхности">
              ${SURFACE_MODE_LABELS.map(([id, label]) => `<option value="${esc(id)}" ${surfaceMode === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
            </select>
            <input class="input" id="ds-v3-domain" aria-label="Описание ниши и задачи" placeholder="Ниша, задача, тон (напр. кофейня в Москве)" value="${esc(domain)}" />
            <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-deal">Подобрать 3 из 6</button>
          </div>
          ${concepts.length === 0
            ? '<div class="section-sub">Выберите формат (сайт, программа, фото, видео, графика или соцсети) и нажмите «Подобрать 3 из 6».</div>'
            : `<div class="cards-grid">
                ${concepts.map((c, idx) => {
                  const pv = previews[idx] || {};
                  const isSel = idx === selectedIdx;
                  const dist = Number(c.look_distance_min ?? 1);
                  const photo = c.photo_direction || {};
                  return `
                    <div class="sub-box">
                      <div class="inline-actions">
                        <strong>${esc(pv.materialTitle || c.material)}</strong>
                        <span class="pill ${isSel ? 'pill-ok' : 'pill-info'}">${isSel ? 'Выбрано' : `Вариант ${idx + 1}`}</span>
                      </div>
                      <div class="section-sub">Макроструктура: <span class="mono">${esc(pv.macroTitle || c.macrostructure)}</span></div>
                      <div class="section-sub">Шрифт: ${esc(c.axes?.typography?.display_family || '—')} · Трекинг RU: +${fmtNum(c.axes?.typography?.cyrillic_tracking_pct || 0)}%</div>
                      <div class="section-sub">Акцент: <span class="mono">${esc(pv.accentHex || c.axes?.color?.accent_hex || '—')}</span> (WCAG ${esc(pv.wcagFg || '—')}:1)</div>
                      <div class="section-sub">Оптика/плёнка: <span class="mono">${esc(photo.optics?.focal_mm || '—')} · ${esc(photo.film_color?.stock || '—')}</span></div>
                      <div class="section-sub">Дистанция Look Ledger: <span class="mono">${esc(dist)}</span></div>
                      <div class="inline-actions">
                        <button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : ''}" data-action="ds-v3-select-concept" data-idx="${idx}">Взять в работу</button>
                        <button type="button" class="btn btn-sm" data-action="ds-v3-lock-look" data-idx="${idx}">Закрепить в Ledger</button>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>`}
        </div>

        <div class="sub-box">
          <strong>2. Глаголы управления вкусом (обратимые патчи DNA с защитой WCAG)</strong>
          <div class="inline-actions">
            ${steeringVerbs.map((verb) => `
              <button type="button" class="btn btn-sm" data-action="ds-v3-steer" data-verb="${esc(verb)}" ${!activeDna ? 'disabled' : ''}>${esc(verb)}</button>
            `).join('')}
            <button type="button" class="btn btn-sm" data-action="ds-v3-undo-steer" ${!undoAvailable ? 'disabled' : ''}>Откатить правку</button>
          </div>
          ${!activeDna
            ? '<div class="section-sub">Сначала подберите концепцию выше — затем можно точными командами менять характер, плотность, шрифт и моушн.</div>'
            : `<div class="section-sub">Активный DNA: <span class="mono">${esc(activeDna.material)}</span> · плотность <span class="mono">${esc(activeDna.axes?.density || '—')}</span> · акцент <span class="mono">${esc(activeDna.axes?.color?.accent_hex || '—')}</span> · шрифт ${esc(activeDna.axes?.typography?.display_family || '—')}</div>`}
          ${steeringOut?.checklist ? `
            <div class="cards-grid-compact">
              ${steeringOut.checklist.slice(0, 6).map((ch) => `
                <div class="sub-box">
                  <div class="section-sub"><strong>${esc(ch.id)}</strong> · ${esc(ch.status)}</div>
                  <div class="section-sub">${esc(ch.question)}</div>
                </div>
              `).join('')}
            </div>` : ''}
          ${steeringOut?.suggestions?.length ? steeringOut.suggestions.map((s) => `<div class="section-sub">${esc(s)}</div>`).join('') : ''}
        </div>

        <div class="sub-box">
          <strong>3. Анти-слоп проверка текста и кириллицы (RU/EN Copy-Lint)</strong>
          <textarea class="input ds-snippet-box" id="ds-v3-copy-input" aria-label="Текст заголовка или CTA для проверки">${esc(copyText)}</textarea>
          <div class="inline-actions">
            <select class="select" id="ds-v3-copy-locale" aria-label="Язык текста">
              <option value="ru" ${copyLocale === 'ru' ? 'selected' : ''}>Русский (RU)</option>
              <option value="en" ${copyLocale === 'en' ? 'selected' : ''}>English (EN)</option>
            </select>
            <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-lint-copy">Проверить текст</button>
          </div>
          ${copyRep ? `
            <div class="section-sub">
              <strong>Оценка: <span class="pill ${copyRep.score >= 85 ? 'pill-ok' : copyRep.score >= 60 ? 'pill-warn' : 'pill-danger'}">${esc(copyRep.score)}/100 (${esc(copyRep.grade)})</span></strong>
              · слов: ${fmtNum(copyRep.metrics?.words || 0)} · знаков: ${fmtNum(copyRep.metrics?.chars || 0)}
            </div>
            ${(copyRep.findings || []).length === 0
              ? '<div class="section-sub">Штампов, фейковых цифр и слабого CTA не обнаружено.</div>'
              : (copyRep.findings || []).map((f) => `<div class="section-sub">[${esc(f.severity)}] ${esc(f.message)}</div>`).join('')}` : ''}
        </div>

        <div class="sub-box">
          <strong>4. Реестр медиа-движков (активные + облачные и локальные слоты)</strong>
          <div class="cards-grid-compact">
            ${(providers.items || []).map((p) => `
              <div class="sub-box">
                <div class="inline-actions">
                  <strong>${esc(p.title)}</strong>
                  <span class="pill ${PROVIDER_STATUS_PILL[p.status] || 'pill-info'}">${esc(PROVIDER_STATUS_LABEL[p.status] || p.status)}</span>
                </div>
                <div class="section-sub">${esc(p.notes)}</div>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="sub-box">
          <strong>5. Живой Visual Gate v2 (Chrome/Edge CDP · 3/8 ширин · 25% тест · Hero-First · Слепой ревьюер)</strong>
          <div class="inline-actions">
            <span class="pill ${cdpInfo.browserFound ? 'pill-ok' : 'pill-warn'}">${cdpInfo.browserFound ? `CDP готов: ${esc(cdpInfo.browserName)}` : 'CDP браузер не найден'}</span>
            <select class="select" id="ds-v3-vg-matrix" aria-label="Матрица ширин Visual Gate">
              <option value="quick" ${vgMatrix === 'quick' ? 'selected' : ''}>Быстро (3 ширины)</option>
              <option value="full8" ${vgMatrix === 'full8' ? 'selected' : ''}>Полная (8 ширин)</option>
            </select>
            <select class="select" id="ds-v3-reviewer-provider" aria-label="ИИ для слепого ревью">
              ${['workbuddy', 'codex', 'kimi', 'deepseek', 'zcode', 'qoder', 'mimo'].map((p) => `<option value="${esc(p)}" ${vgReviewer === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm" data-action="ds-v3-vg-preset" data-preset="clean">Чистый эталон</button>
            <button type="button" class="btn btn-sm" data-action="ds-v3-vg-preset" data-preset="slop">Тест на слоп</button>
            <button type="button" class="btn btn-sm btn-primary" data-action="ds-v3-run-vg">Запустить CDP-проверку</button>
            <button type="button" class="btn btn-sm" data-action="ds-v3-blind-review" ${!vgReport ? 'disabled' : ''}>Слепой ревьюер</button>
          </div>
          <textarea class="input ds-snippet-box" id="ds-v3-vg-html" aria-label="HTML для живой CDP-проверки">${esc(vgHtml)}</textarea>
          ${vgReport ? `
            <div class="section-sub">
              <strong>Вердикт CDP: <span class="pill ${vgReport.status === 'PASS' ? 'pill-ok' : vgReport.status === 'NOT_COVERED' ? 'pill-warn' : 'pill-danger'}">${esc(vgReport.status)}</span></strong>
              ${vgReport.score !== undefined ? `· Оценка: ${fmtNum(vgReport.score)}/100 (${esc(vgReport.grade || '—')}) · Блокеры: ${fmtNum(vgReport.blockersCount || 0)} · Предупреждения: ${fmtNum(vgReport.warningsCount || 0)}` : ''}
            </div>
            ${vgReport.quarterHierarchy ? `<div class="section-sub">25% иерархия: <span class="mono">${esc(vgReport.quarterHierarchy.dominantSignal)}</span> (H1/body=${esc(vgReport.quarterHierarchy.ratio)}, медиа=${esc(vgReport.quarterHierarchy.foldCoveragePct)}%)</div>` : ''}
            ${(vgReport.widthReports || []).length > 0 ? `
              <div class="cards-grid-compact">
                ${(vgReport.widthReports || []).map((wr) => `
                  <div class="sub-box">
                    <div class="section-sub"><strong>${fmtNum(wr.width)}px</strong> · ${wr.pass ? 'PASS' : 'FAIL'} · overflow +${fmtNum(wr.overflowPx || 0)}px</div>
                  </div>
                `).join('')}
              </div>` : ''}
            ${(vgReport.blockers || []).map((b) => `<div class="section-sub">[${esc(b.width || '')}px ${esc(b.id)}] ${esc(b.message)}</div>`).join('')}
            ${vgReport.error ? `<div class="section-sub">Ошибка: ${esc(vgReport.error)}</div>` : ''}` : ''}
          ${vgBlind ? `
            <div class="sub-box">
              <strong>Слепой ревьюер (${esc(vgBlind.providerId || '—')} · ${esc(vgBlind.role || 'finish-reviewer')}): <span class="pill ${vgBlind.verdict?.verdict === 'PASS' ? 'pill-ok' : 'pill-warn'}">${esc(vgBlind.verdict?.verdict || vgBlind.status)}</span></strong>
              ${vgBlind.error ? `<div class="section-sub">${esc(vgBlind.error)}</div>` : ''}
              ${(vgBlind.verdict?.improvements || []).map((line) => `<div class="section-sub">• ${esc(line)}</div>`).join('')}
            </div>` : ''}
        </div>

        ${renderStudioV3CreativeSection(ds, state)}

        ${renderStudioV3VideoSection(ds, state)}

        ${recentLooks.length > 0 ? `
          <div class="sub-box">
            <strong>9. Последние закреплённые решения (Look Ledger)</strong>
            <div class="cards-grid-compact">
              ${recentLooks.map((entry) => `
                <div class="sub-box">
                  <div class="section-sub"><strong>${esc(entry.project_id)}</strong> · ${esc(entry.modality)}</div>
                  <div class="section-sub mono">${esc(entry.material)} × ${esc(entry.macrostructure)}</div>
                </div>
              `).join('')}
            </div>
          </div>` : ''}
      </div>
    </div>
  `;
}
