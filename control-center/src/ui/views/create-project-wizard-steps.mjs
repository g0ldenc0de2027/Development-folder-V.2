import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { WIZARD_MODES, slugifyProjectName } from '../../core/project-wizard-logic.mjs';

const PROFILES = ['ts-web', 'py-api', 'go-service', 'flutter-app', 'docker-infra', 'rust-service', 'dotnet-api', 'py-data', 'db-stack'];
const PRODUCT_TYPES = [
  ['webapp', 'Веб-приложение / SaaS'],
  ['site', 'Сайт / Лендинг'],
  ['service', 'API / Бэкенд-сервис'],
  ['desktop', 'Desktop (Windows)'],
  ['mobile', 'Мобильное (iOS / Android)'],
  ['bot', 'Бот / CLI / Автоматизация'],
];
const ARCHETYPES = [
  ['ai-agent-workbench', 'AI Agent Workbench'],
  ['industrial-precision', 'Industrial Precision'],
  ['telemetry-finops', 'Telemetry & FinOps'],
  ['clinical-calm', 'Clinical Calm'],
  ['editorial-magazine', 'Editorial Magazine'],
  ['commerce-luxury', 'Commerce Luxury'],
  ['tactile-warmth', 'Tactile Warmth'],
  ['creator-audio-daw', 'Creator Audio DAW'],
];
const TOOLCHAIN_LABELS = [
  ['git', 'Git'], ['pwsh', 'pwsh'], ['node', 'Node'], ['pnpm', 'pnpm'],
  ['uv', 'uv'], ['python', 'Python'], ['go', 'Go'], ['cargo', 'Cargo'],
  ['dotnet', '.NET'], ['docker', 'Docker'], ['ffmpeg', 'FFmpeg'],
];

const stepWrap = (stepId, hidden, inner) => `<section class="panel df-wiz-panel" data-wiz-step="${esc(stepId)}"${hidden ? ' hidden' : ''}>${inner}</section>`;

export function renderWizardSuccessCard(lastCreated) {
  if (!lastCreated || !lastCreated.ok) return '';
  const pathStr = lastCreated.activeWorkspace?.path || lastCreated.targetPath || '';
  const filesCount = Array.isArray(lastCreated.filesWritten) ? lastCreated.filesWritten.length : 0;
  const ver = lastCreated.verification || {};
  const specBadge = ver.specScore != null
    ? `<span class="pill ${ver.specGateEligible ? 'pill-ok' : 'pill-warn'}">Spec Linter: ${esc(ver.specScore)}/100</span>`
    : '';
  const uiBadge = ver.uiSpecPass != null
    ? `<span class="pill ${ver.uiSpecPass ? 'pill-ok' : 'pill-warn'}">UI Spec: ${ver.uiSpecPass ? '7/7 PASS' : `${esc(ver.uiSpecBlockers || 0)} блок.`}</span>`
    : '';
  return `<div class="panel df-wiz-success" role="status"><div class="panel-head"><div class="panel-title df-inline-ico">${dfIcon('check-circle')} Проект «${esc(lastCreated.displayTitle || lastCreated.slug || '')}» создан</div><button type="button" class="btn btn-sm" data-action="cp-reset-success">${dfIcon('plus', { size: 12 })} Новый проект</button></div><div class="panel-body df-stack-sm"><div class="section-sub mono">Путь: <b>${esc(pathStr)}</b></div><div class="df-row-gap df-wrap"><span class="pill pill-ok">Записано файлов: ${esc(filesCount)}</span>${specBadge}${uiBadge}${lastCreated.githubRepo?.slug ? `<span class="pill pill-ok">GitHub: ${esc(lastCreated.githubRepo.slug)}</span>` : ''}${lastCreated.gitRemote?.ok ? '<span class="pill pill-ok">origin настроен</span>' : ''}</div><div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm btn-primary" data-action="open-spec-studio">${dfIcon('file-code', { size: 12 })} Открыть в Spec Studio</button><button type="button" class="btn btn-sm" data-action="set-minimal-tab" data-tab="projects">${dfIcon('bar-chart', { size: 12 })} Перейти к проектам</button></div></div></div>`;
}

export function renderStepFolder(ctx) {
  const { cp, hidden, folderMode, parentDir, existingDir, displayTitle, name, suggestedSlug, validName, target, ghRaw, ghParsed, initGit, presets, selPreset, preflight } = ctx;
  const adopt = Boolean(cp.adoptExisting);
  const pfHtml = preflight ? `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon(preflight.ok ? 'check-circle' : 'alert-triangle')} ${preflight.ok ? `Preflight OK (${esc(preflight.folderState)})` : 'Обнаружены блокеры Preflight'}</strong><span class="pill ${preflight.ok ? 'pill-ok' : 'pill-danger'}">${preflight.ok ? 'Готово' : `${esc((preflight.blockers || []).length)} блок.`}</span></div>${preflight.targetPath ? `<div class="section-sub mono">${esc(preflight.targetPath)}</div>` : ''}${(preflight.blockers || []).map((b) => `<div class="section-sub df-text-danger">${esc(b)}</div>`).join('')}${(preflight.warnings || []).map((w) => `<div class="section-sub df-text-warn">${esc(w)}</div>`).join('')}</div>` : '';

  const parentBlock = `<div class="field"><label for="cp-parent-input">Родительская папка</label><div class="df-row-gap"><input class="input mono df-flex-input" id="cp-parent-input" value="${esc(parentDir)}" placeholder="I:\\...\\Projects"/><button type="button" class="btn btn-sm" data-action="cp-pick-parent">Обзор…</button></div></div>`;
  const existingBlock = `<div class="field"><label for="cp-existing-dir">Уже созданная папка проекта</label><div class="df-row-gap"><input class="input mono df-flex-input" id="cp-existing-dir" value="${esc(existingDir)}" placeholder="I:\\...\\DCF"/><button type="button" class="btn btn-sm" data-action="cp-pick-existing">Выбрать папку…</button></div><label class="df-checkbox-row"><input type="checkbox" id="cp-adopt-existing" ${adopt ? 'checked' : ''}/><span>Принять непустую папку (существующие файлы сохраняются)</span></label></div>`;

  const slugHint = !validName && name
    ? `<div class="df-row-gap df-wrap"><span class="section-sub df-text-danger">Нужен строчный ASCII (2–49: a-z, 0-9, дефис).</span><button type="button" class="btn btn-sm" data-action="cp-apply-slug" data-slug="${esc(suggestedSlug)}">Применить: ${esc(suggestedSlug)}</button></div>`
    : (!name && displayTitle
      ? `<div class="df-row-gap df-wrap"><span class="section-sub">Авто-slug: <code>${esc(slugifyProjectName(displayTitle))}</code></span><button type="button" class="btn btn-sm" data-action="cp-apply-slug" data-slug="${esc(slugifyProjectName(displayTitle))}">Подставить</button></div>`
      : (target ? `<div class="section-sub mono">Целевой путь: <b>${esc(target)}</b></div>` : '<div class="section-sub">Git и CI требуют строчный ASCII-slug; заголовок выше может быть на русском.</div>'));

  return stepWrap('folder', hidden, `<div class="panel-head"><div class="panel-title">1. Папка, название, slug и GitHub</div><button type="button" class="btn btn-sm" data-action="cp-run-preflight">${dfIcon('shield-check', { size: 12 })} Проверить папку</button></div><div class="panel-body df-stack-md"><div class="df-row-gap df-wrap" role="group" aria-label="Режим папки проекта"><button type="button" class="btn btn-sm ${folderMode === 'create_in_parent' ? 'btn-primary' : ''}" data-action="cp-set-folder-mode" data-folder-mode="create_in_parent">${dfIcon('plus', { size: 12 })} Создать новую подпапку</button><button type="button" class="btn btn-sm ${folderMode === 'use_existing_folder' ? 'btn-primary' : ''}" data-action="cp-set-folder-mode" data-folder-mode="use_existing_folder">${dfIcon('folder', { size: 12 })} Использовать созданную папку</button></div><div class="df-grid-2">${folderMode === 'use_existing_folder' ? existingBlock : parentBlock}<div class="field"><label for="cp-display-title">Отображаемое название (любой язык)</label><input class="input" id="cp-display-title" value="${esc(displayTitle)}" placeholder="Комбайн VK Shops (DCF)"/></div></div><div class="df-grid-2"><div class="field"><label for="cp-name-input">Системный slug (a-z, 0-9, -)</label><input class="input mono" id="cp-name-input" value="${esc(name)}" placeholder="my-new-app" aria-invalid="${!validName}"/>${slugHint}</div><div class="field"><label for="cp-github-repo">GitHub-репозиторий (owner/repo, HTTPS или SSH)</label><input class="input mono" id="cp-github-repo" value="${esc(ghRaw)}" placeholder="g0ldenc0de2027/my-new-app" aria-invalid="${!ghParsed.ok}"/>${!ghParsed.ok ? '<div class="section-sub df-text-danger">Укажите owner/repo или https://github.com/owner/repo</div>' : (ghParsed.slug ? `<div class="section-sub mono df-text-ok">origin → ${esc(ghParsed.url)}</div>` : '<div class="section-sub">Можно задать сейчас или позже.</div>')}<label class="df-checkbox-row"><input type="checkbox" id="cp-init-git" ${initGit ? 'checked' : ''}/><span>Инициализировать Git и настроить origin</span></label></div></div><div class="df-preset-grid">${presets.map((pr) => `<button type="button" class="df-preset-card ${selPreset === pr.id ? 'is-selected' : ''}" data-action="cp-select-preset" data-preset="${esc(pr.id)}"><strong class="df-inline-ico">${dfIcon(pr.icon)} ${esc(pr.title)}</strong><span class="section-sub">${esc(pr.desc)}</span></button>`).join('')}</div>${pfHtml}</div>`);
}

export function renderStepInterview(ctx) {
  const { cp, hidden, productType, wizardMode, interview, rec } = ctx;
  const answers = cp.answers && typeof cp.answers === 'object' ? cp.answers : {};
  const qs = Array.isArray(interview?.questions) ? interview.questions : [];
  const recLoading = Boolean(cp.loadingRecommend);
  const escList = Array.isArray(rec?.recommendation?.escalations) ? rec.recommendation.escalations : [];

  const qHtml = wizardMode === 'lite'
    ? `<div class="sub-box df-stack-sm"><strong class="df-inline-ico">${dfIcon('check-circle', { size: 13 })} Режим Lite: 0 обязательных вопросов</strong>${(interview?.assumptions || []).map((a) => `<div class="section-sub">${esc(a.id)} · ${esc(a.text)}</div>`).join('')}</div>`
    : (qs.length
      ? `<div class="df-stack-sm"><div class="df-between df-wrap"><span class="section-sub">Вопросы интервью (${esc(interview.answeredCount || 0)}/${esc(interview.totalCount || qs.length)} · ${esc(interview.completenessPct || 0)}%)</span><button type="button" class="btn btn-sm" data-action="cp-apply-auto-answers">${dfIcon('wand', { size: 12 })} Применить все «Авто»</button></div>${qs.map((q) => {
        const cur = answers[q.id] || q.answer || '';
        return `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><span class="df-row-gap df-wrap"><span class="pill ${q.severity === 'Blocker' ? 'pill-danger' : 'pill-warn'}">${esc(q.trap)}</span><strong>${esc(q.text)}</strong></span>${q.autoDetectedFromBrief ? '<span class="pill pill-info">Из брифа</span>' : (cur ? '<span class="pill pill-ok">Ответ дан</span>' : '')}</div><div class="section-sub">${esc(q.reason || '')}</div><div class="df-row-gap df-wrap">${(q.options || []).map((opt) => {
          const isRec = String(opt).startsWith(`${q.recommended}:`);
          const isSel = cur === opt;
          return `<button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : ''}" data-action="cp-answer-q" data-question-id="${esc(q.id)}" data-answer="${esc(opt)}">${esc(opt)}${isRec ? ' · Авто' : ''}</button>`;
        }).join('')}</div></div>`;
      }).join('')}</div>`
      : `<div class="sub-box df-empty-box"><div class="section-sub">Нажмите «Подобрать стек, вопросы и ТЗ», чтобы получить адаптивное интервью по брифу.</div></div>`);

  const riskStrip = escList.length
    ? `<div class="df-row-gap df-wrap"><span class="section-sub">Риски:</span>${escList.map((e) => `<span class="pill pill-warn">${esc(e)}</span>`).join('')}</div>`
    : '';

  return stepWrap('interview', hidden, `<div class="panel-head"><div class="panel-title">2. Идея, бриф и адаптивное интервью</div><button type="button" class="btn btn-sm btn-primary" data-action="cp-run-recommend" ${recLoading ? 'disabled' : ''}>${dfIcon('sparkles', { size: 12 })} ${recLoading ? 'Анализирую…' : 'Подобрать стек, вопросы и ТЗ'}</button></div><div class="panel-body df-stack-md"><div class="df-grid-2"><div class="field"><label for="cp-product-type">Тип продукта</label><select class="select" id="cp-product-type">${PRODUCT_TYPES.map(([id, lbl]) => `<option value="${id}" ${productType === id ? 'selected' : ''}>${lbl}</option>`).join('')}</select></div><div class="field"><label for="cp-wizard-mode">Глубина мастера</label><select class="select" id="cp-wizard-mode">${WIZARD_MODES.map((m) => `<option value="${m.id}" ${wizardMode === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select></div></div><div class="field"><label for="cp-brief">Стартовый бриф / ТЗ (сохранится в spec/BRIEF.md)</label><textarea class="input" id="cp-brief" rows="4" placeholder="Опишите цель проекта, целевую аудиторию, интеграции, ограничения и критерии приёмки...">${esc(cp.brief || '')}</textarea></div><div class="field"><label for="cp-ref-docs">Справочные материалы / доноры (через запятую или с новой строки)</label><textarea class="input mono" id="cp-ref-docs" rows="2" placeholder="01_API_Audit.md, 02_Compliance.md, path/to/donor">${esc(cp.refDocsRaw || '')}</textarea></div>${riskStrip}${qHtml}</div>`);
}

export function renderStepStack(ctx) {
  const { hidden, selProfiles, tier, risk, nda, fleet, selProv, selModel, kbOk, rec, preflight } = ctx;
  const r = rec?.recommendation || null;
  const tc = rec?.toolchain || preflight?.toolchain || {};
  const tcPills = Object.keys(tc).length
    ? `<div class="df-row-gap df-wrap"><span class="section-sub">Окружение:</span>${TOOLCHAIN_LABELS.map(([id, lbl]) => `<span class="pill ${tc[id] ? 'pill-ok' : ''}">${esc(lbl)}: ${tc[id] ? 'OK' : '—'}</span>`).join('')}</div>`
    : '';
  const recBox = r
    ? `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon('sparkles', { size: 13 })} Рекомендация: ${esc((r.profiles || []).join(', '))} · ${esc(r.tier)} · ${esc(r.riskProfile)}</strong><button type="button" class="btn btn-sm btn-primary" data-action="cp-apply-recommended-stack">Применить стек</button></div>${(r.rationale || []).map((line) => `<div class="section-sub">${esc(line)}</div>`).join('')}${(r.toolchainAlerts || []).map((a) => `<div class="section-sub ${a.level === 'warn' ? 'df-text-warn' : ''}">${esc(a.message)}</div>`).join('')}</div>`
    : '';
  const ndaAlert = nda === 'strict-local-only'
    ? `<div class="sub-box df-inline-ico">${dfIcon('shield-check', { size: 13 })} <span>Активен режим <b>strict-local-only</b>: файлы проекта не должны отправляться в облачные ИИ.</span></div>`
    : '';

  return stepWrap('stack', hidden, `<div class="panel-head"><div class="panel-title">3. Стек, надёжность, NDA и ведущий ИИ</div><button type="button" class="btn btn-sm ${kbOk ? 'btn-ok' : 'btn-warn'}" data-action="shared-kb-open-gate">${dfIcon('database', { size: 12 })} ${kbOk ? 'БЗ подключена' : 'Подключить БЗ'}</button></div><div class="panel-body df-stack-md">${recBox}<div class="df-stack-sm"><span class="section-sub">Профили DF (выбрано: ${esc(selProfiles.length)}):</span><div class="df-row-gap df-wrap">${PROFILES.map((pr) => `<button type="button" class="btn btn-sm ${selProfiles.includes(pr) ? 'btn-primary' : ''}" data-action="cp-toggle-profile" data-profile="${pr}">${pr}</button>`).join('')}</div>${tcPills}</div><div class="df-grid-4"><div class="field"><label for="cp-tier">Tier надёжности</label><select class="select" id="cp-tier">${['C1', 'C2', 'C3'].map((t) => `<option value="${t}" ${tier === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div><div class="field"><label for="cp-risk">Risk Profile</label><select class="select" id="cp-risk">${['Lite', 'Standard', 'Full'].map((rk) => `<option value="${rk}" ${risk === rk ? 'selected' : ''}>${rk}</option>`).join('')}</select></div><div class="field"><label for="cp-nda">NDA</label><select class="select" id="cp-nda">${['private-cloud-ai-ok', 'strict-local-only', 'public'].map((n) => `<option value="${n}" ${nda === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div><div class="field"><label for="cp-lead-provider">Ведущий ИИ</label><select class="select" id="cp-lead-provider">${fleet.map((f) => `<option value="${esc(f.id)}" ${f.id === selProv.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div></div><div class="field"><label for="cp-lead-model">Стартовая модель</label><div class="df-row-gap"><select class="select df-flex-input" id="cp-lead-model">${selProv.models.map((m) => `<option value="${esc(m.id)}" ${m.id === selModel ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select><button type="button" class="btn btn-sm" data-action="probe-fleet" title="Обновить список моделей" aria-label="Обновить список моделей">${dfIcon('refresh', { size: 12 })}</button></div></div>${ndaAlert}</div>`);
}

export function renderStepDesign(ctx) {
  const { cp, hidden, selArch, rec } = ctx;
  const identityMode = ['bespoke', 'family', 'utility-lite'].includes(cp.identityMode) ? cp.identityMode : 'bespoke';
  const concepts = Array.isArray(rec?.designConcepts) ? rec.designConcepts : [];
  const uiVal = rec?.uiSpecValidation || null;
  const conceptsHtml = concepts.length
    ? `<div class="df-wiz-dna-grid">${concepts.map((c, idx) => {
      const active = selArch === c.archetype;
      const ax = c.axes || {};
      return `<button type="button" class="df-wiz-dna-card ${active ? 'is-selected' : ''}" data-action="cp-select-dna-concept" data-archetype="${esc(c.archetype)}" data-concept-idx="${idx}"><div class="df-between"><strong>${esc(c.archetype)}</strong><span class="pill ${active ? 'pill-ok' : ''}">sim: ${esc(c.portfolio_fingerprint?.max_similarity ?? 0)}</span></div><div class="section-sub">${esc(ax.grid?.system || '')} · ${esc(ax.density || '')}</div><div class="section-sub mono">${esc(ax.typography?.display_family || '')} / ${esc(ax.typography?.ui_family || '')}</div><div class="section-sub mono">OKLCH N:${esc(ax.color?.neutral_hue ?? 250)} · A:${esc(ax.color?.accent_hue ?? 250)}</div></button>`;
    }).join('')}</div>`
    : `<div class="sub-box df-empty-box"><div class="section-sub">Нажмите «Синтезировать 3 концепта», чтобы подобрать уникальную Design DNA без повторов в портфолио.</div><button type="button" class="btn btn-sm btn-primary" data-action="cp-run-recommend">${dfIcon('sparkles', { size: 12 })} Синтезировать 3 концепта</button></div>`;

  return stepWrap('design', hidden, `<div class="panel-head"><div class="panel-title">4. DF Design Studio (DNA и UI Spec)</div>${uiVal ? `<span class="pill ${uiVal.pass ? 'pill-ok' : 'pill-warn'}">UI Spec: ${uiVal.pass ? '7/7 PASS' : `${esc(uiVal.blockerCount)} блок.`}</span>` : '<span class="pill">Готов к синтезу</span>'}</div><div class="panel-body df-stack-md"><div class="df-grid-2"><div class="field"><label for="cp-design-archetype">Архетип Design Studio</label><select class="select" id="cp-design-archetype">${ARCHETYPES.map(([id, lbl]) => `<option value="${id}" ${selArch === id ? 'selected' : ''}>${lbl}</option>`).join('')}</select></div><div class="field"><label for="cp-identity-mode">Режим уникальности</label><select class="select" id="cp-identity-mode">${[['bespoke', 'bespoke — уникальный'], ['family', 'family — семейный стиль'], ['utility-lite', 'utility-lite — утилита']].map(([id, lbl]) => `<option value="${id}" ${identityMode === id ? 'selected' : ''}>${lbl}</option>`).join('')}</select></div></div>${conceptsHtml}<div class="section-sub">В проект запишутся <code>.df-design-dna.json</code>, <code>design/design-dna.json</code>, <code>design/design-uispec.json</code> и <code>design/ux-states.json</code> (только SVG <code>df-stroke-24</code>).</div></div>`);
}

export function renderStepBlueprint(ctx) {
  const { cp, hidden, rec } = ctx;
  const specText = cp.specDraft !== undefined ? cp.specDraft : (rec?.specMarkdown || '');
  const lint = rec?.specLint || null;
  const adrMd = rec?.adrMarkdown || '';
  const tasks = rec?.starterTasks?.cards || [];
  const lintBadge = lint
    ? `<span class="pill ${lint.gateEligible ? 'pill-ok' : 'pill-warn'}">Spec Linter: ${esc(lint.score)}/100</span>`
    : '<span class="pill">Черновик</span>';

  return stepWrap('blueprint', hidden, `<div class="panel-head"><div class="panel-title">5. Спецификация (SPEC.md), ADR, задачи и бюджет</div><div class="df-row-gap">${lintBadge}<button type="button" class="btn btn-sm" data-action="cp-regen-blueprint">${dfIcon('refresh', { size: 12 })} Обновить черновик</button></div></div><div class="panel-body df-stack-md"><div class="field"><label for="cp-spec-draft">Черновик spec/SPEC.md (можно править вручную перед созданием)</label><textarea class="input mono" id="cp-spec-draft" rows="8" placeholder="Нажмите «Обновить черновик» или «Подобрать стек, вопросы и ТЗ» на шаге 2...">${esc(specText)}</textarea></div>${adrMd ? `<details class="sub-box"><summary class="df-details-summary">Предпросмотр docs/adr/0001-stack-selection.md</summary><pre class="log-viewer">${esc(adrMd)}</pre></details>` : ''}${tasks.length ? `<details class="sub-box"><summary class="df-details-summary">Стартовые задачи (${esc(tasks.length)}: ${tasks.map((t) => esc(t.id)).join(', ')})</summary><div class="df-stack-sm">${tasks.map((t) => `<div class="section-sub"><b>${esc(t.id)}</b> — ${esc(t.title)} (<code>tasks/${esc(t.filename)}</code>)</div>`).join('')}</div></details>` : ''}<details class="sub-box"><summary class="df-details-summary">План сроков, бюджет ИИ и клиентский контур (опционально)</summary><div class="df-stack-md"><div class="df-grid-4"><div class="field"><label for="cp-start-date">Старт</label><input class="input" type="date" id="cp-start-date" value="${esc(cp.startDate || '')}"/></div><div class="field"><label for="cp-tasks">Задач (план)</label><input class="input mono" type="number" min="1" id="cp-tasks" value="${esc(cp.plannedTasks || '')}" placeholder="авто"/></div><div class="field"><label for="cp-hours">Часов (план)</label><input class="input mono" type="number" min="1" step="0.5" id="cp-hours" value="${esc(cp.plannedHours || '')}" placeholder="авто"/></div><div class="field"><label for="cp-rate">Ставка (₽/ч)</label><input class="input mono" type="number" min="0" id="cp-rate" value="${esc(cp.rateRub ?? '1500')}"/></div></div><div class="df-grid-2"><div class="field"><label for="cp-ai-budget">Бюджет ИИ ($)</label><input class="input mono" type="number" min="0" step="10" id="cp-ai-budget" value="${esc(cp.plannedAiUsd || '')}" placeholder="авто"/></div><div class="field"><label for="cp-risk-buf">Резерв риска (%)</label><input class="input mono" type="number" min="0" max="100" id="cp-risk-buf" value="${esc(cp.riskBufferPct || '')}" placeholder="авто"/></div></div><label class="df-checkbox-row"><input type="checkbox" id="cp-client-contour" ${cp.clientContour ? 'checked' : ''}/><span>Включить клиентский контур (SOW, оферта, акт приёмки, Change Order)</span></label></div></details></div>`);
}

export function renderStepLaunch(ctx) {
  const { hidden, readiness, tree, dry, ghParsed } = ctx;
  const gateClass = readiness.status === 'ready' ? 'is-ready' : (readiness.status === 'blocked' ? 'is-blocked' : 'is-warn');
  const gateLabel = readiness.status === 'ready' ? 'Готов к запуску' : (readiness.status === 'blocked' ? 'Есть блокеры' : 'Готов с замечаниями');
  const gateIcon = readiness.status === 'ready' ? 'check-circle' : (readiness.status === 'blocked' ? 'alert-circle' : 'alert-triangle');

  const treeHtml = tree && Array.isArray(tree.groups)
    ? `<div class="df-wiz-tree">${tree.groups.map((g) => `<div class="sub-box df-stack-sm"><strong>${esc(g.label)} (${esc(g.files.length)})</strong><div class="section-sub mono">${g.files.map((f) => esc(f)).join(' · ')}</div></div>`).join('')}</div>`
    : '';

  const dryHtml = dry ? `<div class="sub-box df-stack-sm"><strong class="df-inline-ico">${dfIcon(dry.ok ? 'check-circle' : 'alert-triangle')} ${dry.ok ? 'Предпросмотр готов (Dry-Run OK)' : esc(dry.error || 'Ошибка Dry-Run')}</strong>${dry.targetPath ? `<div class="section-sub mono">${esc(dry.targetPath)}</div>` : ''}<div class="df-row-gap df-wrap">${dry.designArchetype ? `<span class="pill pill-info">DNA: ${esc(dry.designArchetype)}</span>` : ''}${dry.githubRepo?.slug ? `<span class="pill pill-ok">GitHub: ${esc(dry.githubRepo.slug)}</span>` : '<span class="pill">Без GitHub</span>'}${dry.hasBrief ? '<span class="pill pill-ok">spec/BRIEF.md</span>' : ''}</div>${(dry.warnings || []).length ? `<div class="section-sub df-text-warn">${dry.warnings.map((w) => esc(w)).join(' · ')}</div>` : ''}</div>` : '';

  return stepWrap('launch', hidden, `<div class="panel-head"><div class="panel-title">6. Светофор готовности, дерево файлов и запуск</div><span class="pill ${readiness.status === 'ready' ? 'pill-ok' : (readiness.status === 'blocked' ? 'pill-danger' : 'pill-warn')}">${esc(gateLabel)} · ${esc(readiness.score)}%</span></div><div class="panel-body df-stack-md"><div class="df-wiz-gate ${gateClass}"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon(gateIcon)} ${esc(gateLabel)} (${esc(readiness.score)}%)</strong><span class="section-sub mono">Файлов к созданию: ${esc(tree?.totalFiles || 0)}</span></div><div class="df-row-gap df-wrap">${(readiness.checks || []).map((c) => `<span class="pill ${c.status === 'pass' ? 'pill-ok' : (c.status === 'fail' ? 'pill-danger' : 'pill-warn')}">${esc(c.label)}: ${esc(c.detail)}</span>`).join('')}</div>${(readiness.blockers || []).map((b) => `<div class="section-sub df-text-danger">${esc(b)}</div>`).join('')}${(readiness.warnings || []).map((w) => `<div class="section-sub df-text-warn">${esc(w)}</div>`).join('')}</div>${treeHtml}${dryHtml}<div class="df-between df-wrap"><span class="section-sub">Создаст проект, <code>.df-design-dna.json</code>, <code>design/*</code>, <code>.df-project-meta.json</code>${ghParsed.slug ? ', привяжет GitHub <code>origin</code>' : ''}.</span><div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm" data-action="open-spec-studio">${dfIcon('file-code', { size: 12 })} Собрать ТЗ в Spec Studio</button><button type="button" class="btn btn-sm" data-action="cp-submit" data-dry-run="1">Предпросмотр (Dry-Run)</button><button type="button" class="btn btn-sm btn-primary" data-action="cp-submit" data-dry-run="0" ${readiness.status === 'blocked' ? 'disabled' : ''}>Создать и открыть проект</button></div></div></div>`);
}
