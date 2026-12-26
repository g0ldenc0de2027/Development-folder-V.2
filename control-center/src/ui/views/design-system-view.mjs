import { esc, fmtBytes, fmtNum } from '../components.mjs';
import { renderStudioV3Subtab } from './design-studio-v3-tab.mjs';
import { registerView } from './registry.mjs';

const LOCALE_SAMPLES = Object.freeze([
  { code: 'ru', label: 'Русский', dir: 'ltr', sample: 'Запустить проверку контраста и состояний' },
  { code: 'en', label: 'English', dir: 'ltr', sample: 'Run contrast and state coverage verification' },
  { code: 'zh-Hans', label: '简体中文', dir: 'ltr', sample: '运行对比度与界面状态完整度检查' },
  { code: 'hi', label: 'हिन्दी', dir: 'ltr', sample: 'कंट्रास्ट और सभी UI अवस्थाओं की जांच चलाएं' },
  { code: 'es', label: 'Español', dir: 'ltr', sample: 'Ejecutar verificación de contraste y estados' },
  { code: 'ar', label: 'العربية (RTL)', dir: 'rtl', sample: 'تشغيل فحص التباين والحالات للنظام' },
  { code: 'fr', label: 'Français', dir: 'ltr', sample: 'Lancer la vérification de contraste et états' },
  { code: 'bn', label: 'বাংলা', dir: 'ltr', sample: 'কনট্রাস্ট এবং UI স্টেট যাচাই চালু করুন' },
  { code: 'pt-BR', label: 'Português (BR)', dir: 'ltr', sample: 'Executar verificação de contraste e estados' },
  { code: 'de', label: 'Deutsch (+35%)', dir: 'ltr', sample: 'Kontrast- und Zustandsüberprüfung starten' },
]);

const STATES_15 = Object.freeze([
  'default', 'hover', 'active', 'focus-visible', 'disabled',
  'loading', 'empty', 'error (RFC 9457)', 'partial', 'success',
  'no-permission', 'offline', 'stale', 'optimistic', 'rate-limited',
]);

function renderTokensSubtab(ds, state, activeTheme, activeDensity, activeAccent, isRtl) {
  const tokenFilter = String(state.dsTokenFilter || '').trim().toLowerCase();
  const tokensSample = (ds.tokensSample || []).filter((t) => {
    if (!tokenFilter) return true;
    return t.id.toLowerCase().includes(tokenFilter) || t.cssVar.toLowerCase().includes(tokenFilter) || t.layer.toLowerCase().includes(tokenFilter);
  });
  const rowCap = tokenFilter ? 50 : 24;
  const shownTokens = tokensSample.slice(0, rowCap);
  const contrastRows = (ds.contrastRows?.[activeTheme] || []).slice(0, 14);
  const schemes = (ds.themes18 || []).filter((s) => (activeTheme === 'dark' ? s.theme === 'dark' : s.theme === 'light'));

  return `
    <div class="panel" data-df-theme="${esc(activeTheme)}" data-df-density="${esc(activeDensity)}" data-df-accent="${esc(activeAccent)}" dir="${isRtl ? 'rtl' : 'ltr'}">
      <div class="panel-head">
        <div class="panel-title">Живая витрина токенов, 18 схем multi-accent и 10 локалей (Правила 7 и 15)</div>
        <div class="inline-actions">
          ${['light', 'dark', 'high-contrast'].map((th) => `
            <button type="button" class="btn btn-sm ${activeTheme === th ? 'btn-primary' : ''}" data-action="ds-set-theme" data-theme="${esc(th)}" aria-pressed="${activeTheme === th ? 'true' : 'false'}">${esc(th)}</button>
          `).join('')}
          ${['compact', 'comfortable', 'spacious'].map((dn) => `
            <button type="button" class="btn btn-sm ${activeDensity === dn ? 'btn-primary' : ''}" data-action="ds-set-density" data-density="${esc(dn)}" aria-pressed="${activeDensity === dn ? 'true' : 'false'}">${esc(dn)}</button>
          `).join('')}
          <button type="button" class="btn btn-sm ${isRtl ? 'btn-primary' : ''}" data-action="ds-toggle-rtl" aria-pressed="${isRtl ? 'true' : 'false'}">${isRtl ? 'RTL: ВКЛ (ar)' : 'RTL: ВЫКЛ'}</button>
        </div>
      </div>
      <div class="panel-body ds-studio-panel">
        <div class="sub-box">
          <strong>9 акцентов × 2 темы = 18 сертифицированных схем (тема: ${esc(activeTheme === 'dark' ? 'dark' : 'light')}, акцент: ${esc(activeAccent)})</strong>
          <div class="ds-swatch-grid">
            ${schemes.map((s) => {
              const isSelected = s.accentId === activeAccent;
              return `
              <button type="button" class="ds-scheme-card ${isSelected ? 'active' : ''}" data-action="ds-set-accent" data-accent="${esc(s.accentId)}" aria-pressed="${isSelected ? 'true' : 'false'}">
                <div class="ds-swatch-row">
                  <span class="ds-swatch-dot ds-swatch-${esc(s.accentId)}" aria-hidden="true"></span>
                  <strong>${esc(s.label)}</strong>
                </div>
                <div class="section-sub mono"><bdi dir="ltr">${esc(s.accentPrimary)}</bdi></div>
                <div class="section-sub">WCAG ${esc(s.checks?.fgOnPrimaryWcag)}:1 · APCA Lc ${esc(s.checks?.fgOnPrimaryApcaLc)}</div>
              </button>`;
            }).join('')}
          </div>
        </div>

        <div class="sub-box">
          <strong>Все 10 обязательных локалей Правила 15 (line-height &gt;= 1.5 для ar/hi/bn, изоляция &lt;bdi&gt;)</strong>
          <div class="cards-grid-compact">
            ${LOCALE_SAMPLES.map((loc) => `
              <div class="sub-box" lang="${esc(loc.code)}" dir="${esc(loc.dir)}">
                <div class="section-sub"><bdi dir="ltr" class="mono">${esc(loc.code)}</bdi> — ${esc(loc.label)}</div>
                <div>${esc(loc.sample)}</div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    </div>

    <div class="split-2">
      <div class="panel">
        <div class="panel-head"><div class="panel-title">Отчёт T0: WCAG 2.2 AA + APCA Lc (${esc(activeTheme)})</div></div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Пара</th><th>WCAG</th><th>APCA Lc</th><th>Статус</th></tr></thead>
              <tbody>
                ${contrastRows.map((r) => `
                  <tr>
                    <td>${esc(r.id)}</td>
                    <td class="mono">${esc(r.ratioDisplay)} : 1</td>
                    <td class="mono">${esc(r.apcaLc)}</td>
                    <td><span class="pill ${r.pass ? 'pill-ok' : 'pill-danger'}">${r.pass ? 'PASS' : 'FAIL'}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Token Listing (показано ${fmtNum(shownTokens.length)} из ${fmtNum(tokensSample.length)} S+C · всего ${fmtNum(ds.tokenListingCount || 0)})</div>
          <input class="input ds-filter-input" id="ds-token-filter" aria-label="Фильтр токенов" placeholder="Фильтр токенов (напр. action, rtl)..." value="${esc(state.dsTokenFilter || '')}" />
        </div>
        <div class="panel-body">
          ${shownTokens.length === 0
            ? '<div class="section-sub">Совпадений по фильтру не найдено. Очистите строку поиска, чтобы увидеть семантические и компонентные токены.</div>'
            : `<div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Слой</th><th>Токен</th><th>CSS-переменная</th><th>Значение</th></tr></thead>
              <tbody>
                ${shownTokens.map((t) => `
                  <tr>
                    <td><span class="pill ${t.layer === 'semantic' ? 'pill-info' : 'pill-ok'}">${t.layer === 'semantic' ? 'S' : 'C'}</span></td>
                    <td class="mono">${esc(t.id)}</td>
                    <td class="mono">${esc(t.cssVar)}</td>
                    <td class="mono">${esc(t.themes?.[activeTheme] || t.value || '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`}
        </div>
      </div>
    </div>
  `;
}

function renderSynthesizerSubtab(state) {
  const synth = state.dsSynthResult;
  const concepts = synth?.concepts || [];
  const previews = synth?.previews || [];
  const uiSpecRep = state.dsUiSpecResult;
  return `
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Синтезатор Design DNA и 3 контрастных концептов для Гейта G4</div>
      </div>
      <div class="panel-body ds-studio-panel">
        <div class="inline-actions">
          <input class="input" id="ds-synth-domain" aria-label="Домен продукта" placeholder="Домен продукта (напр. fintech analytics saas)" value="${esc(state.dsSynthDomain || 'fintech analytics workbench')}" />
          <select class="select" id="ds-synth-identity" aria-label="Режим идентичности">
            ${['bespoke', 'family', 'utility-lite'].map((m) => `<option value="${esc(m)}" ${(state.dsSynthIdentity || 'bespoke') === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-sm btn-primary" data-action="ds-synthesize">Синтезировать концепты G4</button>
          <button type="button" class="btn btn-sm" data-action="ds-validate-uispec">Проверить UI Spec (7 проходов)</button>
        </div>
        ${concepts.length === 0
          ? '<div class="section-sub">Нажмите «Синтезировать концепты G4», чтобы подобрать 3 контрастных архетипа через оффлайн BM25 и OKLCH-солвер.</div>'
          : `<div class="cards-grid">
              ${concepts.map((c, idx) => {
                const pv = previews[idx] || {};
                const sim = Number(c.portfolio_fingerprint?.max_similarity ?? 0);
                const simOk = sim < 0.35;
                return `
                <div class="sub-box">
                  <div class="inline-actions">
                    <strong>Концепт ${idx + 1}: ${esc(pv.title || c.archetype)}</strong>
                    <span class="pill pill-info">${esc(c.axes?.density)}</span>
                  </div>
                  <div class="section-sub">Сетка: <span class="mono">${esc(c.axes?.grid?.system)}</span></div>
                  <div class="section-sub">Шрифты: ${esc(c.axes?.typography?.display_family)} + ${esc(c.axes?.typography?.ui_family)}</div>
                  <div class="section-sub">Акцент: <span class="mono">${esc(pv.accentHexLight || 'auto')}</span> (WCAG ${esc(pv.wcagFg || '—')}:1, APCA ${esc(pv.apcaFg || '—')})</div>
                  <div class="section-sub">Portfolio Similarity: <span class="mono">${esc(sim)}</span> <span class="pill ${simOk ? 'pill-ok' : 'pill-warn'}">${simOk ? 'OK (&lt; 0.35)' : 'CHECK (&gt;= 0.35)'}</span></div>
                </div>`;
              }).join('')}
            </div>`}
        ${uiSpecRep ? `
          <div class="sub-box">
            <strong>7-проходная валидация UI Spec: <span class="pill ${uiSpecRep.pass ? 'pill-ok' : 'pill-danger'}">${uiSpecRep.pass ? 'PASS' : 'FAIL'}</span></strong>
            <div class="section-sub">Проходов: 7 · Ошибок: ${esc((uiSpecRep.issues || []).length)}</div>
            ${(uiSpecRep.issues || []).map((iss) => `<div class="section-sub">[${esc(iss.pass)}] ${esc(iss.path)}: ${esc(iss.observation)} → ${esc(iss.action)}</div>`).join('')}
          </div>` : ''}
      </div>
    </div>
  `;
}

function renderRegistrySubtab(ds, state) {
  const catFilter = state.dsRegistryCat || 'all';
  const items = (ds.registryComponents || []).filter((c) => catFilter === 'all' || c.category === catFilter);
  return `
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Реестр компонентов (${items.length} / ${ds.registryComponents?.length || 0}) и 15 состояний UI</div>
        <div class="inline-actions">
          ${['all', 'foundation', 'input', 'feedback', 'navigation', 'data', 'ai-native'].map((cat) => `
            <button type="button" class="btn btn-sm ${catFilter === cat ? 'btn-primary' : ''}" data-action="ds-reg-cat" data-cat="${esc(cat)}" aria-pressed="${catFilter === cat ? 'true' : 'false'}">${esc(cat)}</button>
          `).join('')}
        </div>
      </div>
      <div class="panel-body ds-studio-panel">
        <div class="inline-actions">
          ${STATES_15.map((st) => `<span class="pill">${esc(st)}</span>`).join('')}
        </div>
        <div class="table-wrap">
          <table class="cc-table">
            <thead><tr><th>ID компонента</th><th>Категория</th><th>Maturity</th><th>FSM-автомат</th><th>A11y-роли</th></tr></thead>
            <tbody>
              ${items.map((c) => `
                <tr>
                  <td class="mono">${esc(c.id)}</td>
                  <td>${esc(c.category)}</td>
                  <td><span class="pill ${c.maturity === 'stable' ? 'pill-ok' : 'pill-warn'}">${esc(c.maturity)}</span></td>
                  <td class="mono">${esc(c.fsm_spec)}</td>
                  <td class="mono">${esc((c.a11y_roles || []).join(', '))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

const RUBRIC_LABELS = [
  ['specificity', 'Специфичность'],
  ['hierarchy', 'Иерархия'],
  ['consistency', 'Консистентность'],
  ['originality', 'Оригинальность'],
  ['craft', 'Крафт'],
  ['accessibility', 'Доступность (A11y)'],
  ['truthfulness', 'Честность'],
  ['practicality', 'Практичность'],
];

function renderRubricGrid(rubric) {
  if (!rubric || typeof rubric !== 'object') return '';
  return `
    <div class="ds-rubric-grid" aria-label="Независимая 8-осевая рубрика 0..4">
      ${RUBRIC_LABELS.map(([key, label]) => {
        const val = Math.max(0, Math.min(4, Number(rubric[key] ?? 4)));
        const pillCls = val >= 4 ? 'pill-ok' : val >= 2 ? 'pill-warn' : 'pill-danger';
        return `
          <div class="ds-rubric-card">
            <div class="ds-rubric-head">
              <span>${esc(label)}</span>
              <span class="pill ${pillCls}">${fmtNum(val)}/4</span>
            </div>
            <progress class="ds-rubric-meter" max="4" value="${fmtNum(val)}" aria-label="${esc(label)}: ${fmtNum(val)} из 4"></progress>
          </div>`;
      }).join('')}
    </div>`;
}

function renderLinterSubtab(state) {
  const rep = state.dsLintResult;
  const fix = state.dsFixResult;
  const appliedRules = fix ? [...new Set((fix.edits || []).map((e) => e.rule).filter(Boolean))] : [];
  return `
    <div class="panel">
      <div class="panel-head"><div class="panel-title">Интерактивный Anti-Slop Линтер (DS-SLOP-01..35 · v3.0)</div></div>
      <div class="panel-body ds-studio-panel">
        <textarea class="input ds-snippet-box" id="ds-lint-snippet" aria-label="Фрагмент HTML или CSS для проверки" placeholder="Вставьте фрагмент HTML/CSS для проверки на нейрослоп...">${esc(state.dsLintSnippet || '<section class="panel" dir="auto"><button class="btn btn-primary" type="button">Сохранить отчёт</button></section>')}</textarea>
        <div class="inline-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="ds-run-lint">Проверить фрагмент</button>
          <button type="button" class="btn btn-sm" data-action="ds-fix-lint">Авто-исправить (--fix)</button>
          <button type="button" class="btn btn-sm" data-action="ds-lint-preset" data-preset="clean">Чистый эталон</button>
          <button type="button" class="btn btn-sm" data-action="ds-lint-preset" data-preset="slop">Тест на нейрослоп</button>
        </div>
        ${fix ? `
          <div class="sub-box">
            <strong>${fix.totalEdits > 0
              ? `Авто-исправление (--fix): применено ${fmtNum(fix.totalEdits)} безопасных правок`
              : 'Авто-исправление (--fix): безопасных авто-правок не требуется'}</strong>
            ${appliedRules.length > 0 ? `<div class="section-sub mono">Исправленные правила: ${esc(appliedRules.join(', '))}</div>` : ''}
          </div>` : ''}
        ${rep ? `
          <div class="sub-box">
            <strong>Вердикт: <span class="pill ${rep.verdict === 'FAIL' ? 'pill-danger' : 'pill-ok'}">${esc(rep.verdict)}</span> · Оценка: ${esc(rep.score)}/10 · Блокеры: ${esc(rep.blockerCount)}</strong>
            ${renderRubricGrid(rep.rubric)}
            ${(rep.findings || []).length === 0
              ? '<div class="section-sub">Нарушений DS-SLOP-01..35 не обнаружено. Код соответствует канону DF Design Engine v3.0.</div>'
              : (rep.findings || []).map((f) => `
              <div class="section-sub">[${esc(f.rule)}] (${f.blocker ? 'BLOCKER' : 'WARN'}) ${esc(f.title)} → ${esc(f.fix)}</div>
            `).join('')}
          </div>` : ''}
      </div>
    </div>
  `;
}

function renderCatalogSubtab(ds) {
  const cat = ds.catalogV3 || {};
  const pairings = (cat.fontPairings || []).slice(0, 10);
  const palettes = cat.datavizPalettes || [];
  const recipes = cat.motionRecipes || [];
  const iconIds = cat.iconsSample || [];
  return `
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Каталог v3: ${fmtNum(cat.archetypesCount || 18)} архетипов · ${fmtNum((cat.fontPairings || []).length)} шрифтовых пар · ${fmtNum(cat.iconsCount || 0)} иконок</div>
      </div>
      <div class="panel-body ds-studio-panel">
        <div class="sub-box">
          <strong>Шрифтовые пары с кириллицей и 10 локалями (self-hosted / OFL)</strong>
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Пара</th><th>Display</th><th>Mono</th><th>Лицензия</th></tr></thead>
              <tbody>
                ${pairings.map((p) => `<tr><td class="mono">${esc(p.id)}</td><td>${esc(p.display)}</td><td class="mono">${esc(p.mono)}</td><td>${esc(p.license)}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="sub-box">
          <strong>Colorblind-safe палитры DataViz (OKLCH)</strong>
          <div class="inline-actions">
            ${palettes.map((p) => `<span class="pill pill-info">${esc(p.id)} (${fmtNum(p.stops)})</span>`).join('')}
          </div>
        </div>
        <div class="sub-box">
          <strong>Motion &amp; CSS 2026 пресеты (@starting-style, linear(), Anchor)</strong>
          <div class="inline-actions">
            ${recipes.map((r) => `<span class="pill">${esc(r.title)}</span>`).join('')}
          </div>
        </div>
        <div class="sub-box">
          <strong>Библиотека df-stroke-24 (${fmtNum(cat.iconsCount || 0)} безопасных SVG-иконок с RTL-флагами)</strong>
          <div class="inline-actions">
            ${iconIds.map((id) => `<span class="pill mono">${esc(id)}</span>`).join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderAdvisorModal(findings, isOpen) {
  if (!isOpen) return '';
  return `
    <div class="ds-advisor-backdrop" data-action="ds-advisor-close">
      <div class="ds-advisor-modal modal" role="dialog" aria-modal="true" aria-label="Радар модернизации DF Design Engine" tabindex="-1">
        <div class="panel-head">
          <div class="panel-title">Радар модернизации (решения сохраняются локально)</div>
          <button type="button" class="btn btn-sm" data-action="ds-advisor-close">Закрыть</button>
        </div>
        <div class="panel-body ds-studio-panel">
          ${findings.map((f) => `
            <div class="sub-box">
              <div class="inline-actions">
                <strong>${esc(f.title)}</strong>
                <span class="pill pill-info">${esc(f.axis)}</span>
                <span class="pill ${f.decision === 'accepted' ? 'pill-ok' : f.decision === 'dismissed' ? 'pill-danger' : 'pill-warn'}">${esc(f.decision)}</span>
              </div>
              <div class="section-sub">Нашли: ${esc(f.found)}</div>
              <div class="section-sub">Эффект: ${esc(f.effect)}</div>
              <div class="section-sub">Цена/риск: ${esc(f.costRisk)}</div>
              <div class="inline-actions">
                <button type="button" class="btn btn-sm btn-primary" data-action="ds-advisor-decide" data-finding-id="${esc(f.id)}" data-decision="accepted">Да, модернизировать</button>
                <button type="button" class="btn btn-sm" data-action="ds-advisor-decide" data-finding-id="${esc(f.id)}" data-decision="deferred">Отложить</button>
                <button type="button" class="btn btn-sm" data-action="ds-advisor-decide" data-finding-id="${esc(f.id)}" data-decision="dismissed">Нет, скрыть</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

registerView({
  id: 'design-system',
  render(state) {
    const ds = state.dashboard?.summaries?.['design-system'] || {};
    const prefs = ds.preferences || { enabled: true, theme: 'auto', density: 'comfortable', accentId: 'blue', previewRtl: false };
    const enabled = ds.enabled !== false && prefs.enabled !== false;
    const stats = ds.stats || {};
    const totalTokens = (stats.staticTokens || 0) + (stats.semanticTokens || 0) + (stats.componentTokens || 0);
    const activeTheme = state.dsPreviewTheme || (prefs.theme === 'auto' ? 'light' : prefs.theme) || 'light';
    const activeDensity = state.dsPreviewDensity || prefs.density || 'comfortable';
    const activeAccent = state.dsPreviewAccent || prefs.accentId || 'blue';
    const isRtl = Boolean(state.dsPreviewRtl ?? prefs.previewRtl);
    const subtab = state.dsSubtab || 'tokens';
    const doesNotDo = ds.doesNotDo || [];
    const findings = ds.upgradeFindings || [];
    const pendingCount = findings.filter((f) => f.decision === 'pending').length;

    return `
      <div class="alert-item">
        <div>
          <strong>Synthetic preview (fixture-only · read-only)</strong>
          <div class="section-sub">
            DF Design Engine v3.0 работает по сгенерированным токенам (${esc(ds.contrastStandard || 'WCAG 2.2 AA + APCA Lc')}), без сетевых запросов и без прямого доступа к хосту.
          </div>
        </div>
        <div class="inline-actions">
          ${findings.length > 0 ? `<button type="button" class="btn btn-sm ${pendingCount > 0 ? 'btn-primary' : ''}" data-action="ds-advisor-open">Радар модернизации (${fmtNum(pendingCount)})</button>` : ''}
          <button type="button" class="btn btn-sm ${enabled ? 'btn-danger' : 'btn-ok'}" data-action="ds-toggle-enabled" data-enabled="${enabled ? '0' : '1'}" aria-pressed="${enabled ? 'true' : 'false'}">
            ${enabled ? 'Откат AC-13: отключить слой DS' : 'Включить слой DS'}
          </button>
        </div>
      </div>

      ${!enabled ? `
        <div class="panel">
          <div class="panel-head"><div class="panel-title">Слой дизайн-системы отключён (Rollback Drill AC-13)</div></div>
          <div class="panel-body">
            <div class="section-sub">DF Control Center работает на базовых стилях без инъекции data-df-theme / data-df-density / data-df-accent. Нажмите «Включить слой DS», чтобы вернуть токены.</div>
          </div>
        </div>` : `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Токены W3C DTCG</div>
          <div class="kpi-value">${fmtNum(totalTokens)}</div>
          <div class="kpi-sub">P:${fmtNum(stats.staticTokens)} · S:${fmtNum(stats.semanticTokens)} · C:${fmtNum(stats.componentTokens)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Размер CSS (бюджет &lt;= 22 KiB)</div>
          <div class="kpi-value">${fmtBytes(stats.cssBytes || 0)}</div>
          <div class="kpi-sub">SHA: <bdi dir="ltr" class="mono">${esc((ds.manifestSha256 || '').slice(0, 12))}</bdi></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Замок T0 (WCAG + APCA)</div>
          <div class="kpi-value">${ds.contrastAllPassed ? 'PASS' : 'CHECK'}</div>
          <div class="kpi-sub">Пар: ${fmtNum(stats.contrastPairs)} · Схем: ${fmtNum(stats.multiAccentSchemes || 18)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Реестр и Состояния</div>
          <div class="kpi-value">${fmtNum((ds.registryComponents || []).length)} комп.</div>
          <div class="kpi-sub">15 состояний · 10 локалей Правила 15</div>
        </div>
      </div>

      <div class="ds-subtabs" role="tablist" aria-label="Разделы Design Studio">
        ${[
          { id: 'studio-v3', label: 'Студия v3 (6 форматов)' },
          { id: 'tokens', label: 'Токены и 18 тем' },
          { id: 'synthesizer', label: 'Синтезатор G4 (3 концепта)' },
          { id: 'registry', label: 'Реестр и 15 состояний' },
          { id: 'catalog', label: 'Каталог v3' },
          { id: 'linter', label: 'Анти-слоп Линтер' },
        ].map((tab) => `
          <button type="button" role="tab" aria-selected="${subtab === tab.id ? 'true' : 'false'}" class="btn btn-sm ${subtab === tab.id ? 'btn-primary' : ''}" data-action="ds-subtab" data-subtab="${esc(tab.id)}">${esc(tab.label)}</button>
        `).join('')}
      </div>

      ${subtab === 'studio-v3' ? renderStudioV3Subtab(ds, state) : ''}
      ${subtab === 'tokens' ? renderTokensSubtab(ds, state, activeTheme, activeDensity, activeAccent, isRtl) : ''}
      ${subtab === 'synthesizer' ? renderSynthesizerSubtab(state) : ''}
      ${subtab === 'registry' ? renderRegistrySubtab(ds, state) : ''}
      ${subtab === 'catalog' ? renderCatalogSubtab(ds) : ''}
      ${subtab === 'linter' ? renderLinterSubtab(state) : ''}

      <div class="sub-box">
        <strong>Граница полномочий модуля («Не делает»):</strong>
        ${doesNotDo.map((line) => `<div class="section-sub">• ${esc(line)}</div>`).join('')}
      </div>
      ${renderAdvisorModal(findings, Boolean(state.dsAdvisorModalOpen))}`}
    `;
  },
});
