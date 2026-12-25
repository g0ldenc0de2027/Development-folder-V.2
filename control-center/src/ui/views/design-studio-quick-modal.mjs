import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const THEMES = [
  ['auto', 'Auto'],
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['high-contrast', 'HC'],
];

const DENSITIES = [
  ['compact', 'Compact'],
  ['comfortable', 'Normal'],
  ['spacious', 'Airy'],
];

const ACCENTS = [
  ['blue', 'Blue'],
  ['indigo', 'Indigo'],
  ['purple', 'Purple'],
  ['pink', 'Pink'],
  ['red', 'Red'],
  ['orange', 'Orange'],
  ['amber', 'Amber'],
  ['green', 'Green'],
  ['teal', 'Teal'],
];

export function renderDesignStudioQuickModal(dashboard = {}, state = {}) {
  if (!state.dsQuickModalOpen) return '';
  const ds = dashboard?.summaries?.['design-system'] || {};
  const prefs = ds.preferences || {};
  const activeTheme = state.dsPreviewTheme || prefs.theme || state.themeMode || 'auto';
  const activeDensity = state.dsPreviewDensity || prefs.density || 'comfortable';
  const activeAccent = state.dsPreviewAccent || prefs.accentId || 'blue';
  const isRtl = Boolean(state.dsPreviewRtl ?? prefs.previewRtl);
  const stats = ds.stats || {};
  const pairs = stats.contrastPairs ?? '—';
  const schemes = stats.multiAccentSchemes ?? (ds.themes18?.length || '—');
  const archetype = ds.preferences?.archetype || dashboard?.summaries?.['workspace-picker']?.activeProject?.designArchetype || 'auto';
  const badgeOk = ds.contrastAllPassed !== false && Boolean(stats.contrastPairs);
  const badgeTxt = ds.contrastAllPassed === false ? 'CHECK' : (stats.contrastPairs ? 'PREMIUM 10/10' : 'НЕТ ДАННЫХ');

  return `<div class="backdrop center" data-action="close-modal"><div class="modal df-modal-md" role="dialog" aria-modal="true" aria-labelledby="modal-title-ds-quick" tabindex="-1"><div class="modal-head"><div class="df-row-gap"><strong id="modal-title-ds-quick" class="df-inline-ico">${dfIcon('sliders')} DF Design Studio v2.0</strong><span class="pill ${badgeOk ? 'pill-ok' : 'pill-warn'}">${esc(badgeTxt)}</span></div><button type="button" class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close')}</button></div><div class="modal-body df-stack-md"><div class="sub-box df-stack-sm"><div class="df-between"><span class="section-sub">Архетип: <strong class="mono">${esc(archetype)}</strong></span><span class="pill pill-info mono">df-stroke-24</span></div><div class="section-sub">Контраст: <strong>${esc(pairs)}</strong> · Схем: <strong>${esc(schemes)}</strong> · IA &le; 3</div></div><div class="df-stack-sm"><div class="section-sub"><strong>Тема оформления</strong></div><div class="fc-seg" role="group" aria-label="Тема">${THEMES.map(([id, lbl]) => `<button type="button" class="fc-seg-btn${activeTheme === id ? ' is-active' : ''}" aria-pressed="${activeTheme === id}" data-action="ds-set-theme" data-theme="${id}">${lbl}</button>`).join('')}</div></div><div class="df-stack-sm"><div class="section-sub"><strong>Плотность интерфейса</strong></div><div class="fc-seg" role="group" aria-label="Плотность">${DENSITIES.map(([id, lbl]) => `<button type="button" class="fc-seg-btn${activeDensity === id ? ' is-active' : ''}" aria-pressed="${activeDensity === id}" data-action="ds-set-density" data-density="${id}">${lbl}</button>`).join('')}</div></div><div class="df-stack-sm"><div class="section-sub"><strong>Акцентная схема (OKLCH)</strong></div><div class="df-accent-grid">${ACCENTS.map(([id, lbl]) => `<button type="button" class="ds-scheme-card${activeAccent === id ? ' active' : ''}" data-action="ds-set-accent" data-accent="${id}" aria-pressed="${activeAccent === id}"><span class="ds-swatch-row"><span class="ds-swatch-dot ds-swatch-${id}" aria-hidden="true"></span><span>${lbl}</span></span></button>`).join('')}</div></div><div class="df-between"><span class="section-sub">Направление письма (RTL)</span><button type="button" class="btn btn-sm${isRtl ? ' btn-primary' : ''}" data-action="ds-toggle-rtl" aria-pressed="${isRtl}">${dfIcon('globe')} ${isRtl ? 'RTL: ВКЛ' : 'RTL: ВЫКЛ'}</button></div></div><div class="modal-foot df-between"><button type="button" class="btn btn-sm" data-action="open-design-studio-tab">${dfIcon('wand')} Открыть студию</button><button type="button" class="btn btn-sm btn-primary" data-action="close-modal">Готово</button></div></div></div>`;
}
