import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import {
  CANONICAL_SLUG_RE,
  WIZARD_STEPS,
  buildWizardFileTreePreview,
  buildWizardInterview,
  evaluateWizardReadiness,
  slugifyProjectName,
} from '../../core/project-wizard-logic.mjs';
import {
  renderStepBlueprint,
  renderStepDesign,
  renderStepFolder,
  renderStepInterview,
  renderStepLaunch,
  renderStepStack,
  renderWizardSuccessCard,
} from './create-project-wizard-steps.mjs';

const PRESETS = [
  { id: 'site', icon: 'globe', title: 'Сайт', desc: 'HTML/Vite, SEO', profiles: ['ts-web'], archetype: 'editorial-magazine' },
  { id: 'webapp', icon: 'layout-sidebar', title: 'Веб-приложение', desc: 'Web + API + тесты', profiles: ['ts-web', 'py-api'], archetype: 'industrial-precision' },
  { id: 'service', icon: 'terminal', title: 'Сервис / API', desc: 'Python/Node/Go', profiles: ['py-api'], archetype: 'ai-agent-workbench' },
  { id: 'mobile', icon: 'contrast', title: 'Мобильное', desc: 'Flutter', profiles: ['flutter-app'], archetype: 'clinical-calm' },
  { id: 'bot', icon: 'bot', title: 'Бот / CLI', desc: 'Автоматизация', profiles: ['py-api'], archetype: 'ai-agent-workbench' },
  { id: 'empty', icon: 'folder', title: 'Пустая папка', desc: 'С нуля', profiles: [], archetype: 'industrial-precision' },
];
const GH_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function parseClientGithubRepo(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: true, empty: true, slug: '', url: '' };
  if (/[\s\0;&|`$<>'"]/.test(s) || s.includes('..')) return { ok: false, slug: '', url: '' };
  const cleaned = s.replace(/\/+$/, '').replace(/\.git$/i, '');
  const slug = GH_SLUG_RE.test(cleaned)
    ? cleaned
    : (/^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/i.exec(cleaned)?.[1]
      || /^git@github\.com:([A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/i.exec(cleaned)?.[1]
      || '');
  if (!slug || !GH_SLUG_RE.test(slug)) return { ok: false, slug: '', url: '' };
  return { ok: true, empty: false, slug, url: `https://github.com/${slug}.git` };
}

const joinPath = (p, n) => {
  const a = String(p || '').trim().replace(/[\\/]+$/, '');
  const b = String(n || '').trim();
  return a && b ? `${a}${a.includes('\\') || /^[A-Za-z]:/.test(a) ? '\\' : '/'}${b}` : '';
};

const parseListInput = (raw) => String(raw || '').split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean);

function dedupeProjects(a = [], b = []) {
  const seen = new Set();
  return [...a, ...b].filter((p) => {
    const k = String(p?.path || '').trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function getFleetChoices(d = {}) {
  const fl = d?.summaries?.['fleet-models'] || {};
  const list = [...(fl.primary || []), ...(fl.extended || [])].filter((p) => p?.config?.enabled)
    .map((p) => {
      const id = String(p.providerId || p.id || '');
      const models = [];
      const seen = new Set();
      for (const m of p.models || []) {
        const mid = String(m?.id || '').trim();
        if (!mid || seen.has(mid)) continue;
        seen.add(mid);
        models.push({ id: mid, label: String(m?.label || mid) });
      }
      const act = String(p.config?.model || p.defaultModel || '').trim();
      if (act && !seen.has(act)) models.unshift({ id: act, label: act });
      if (!models.length) models.push({ id: 'default', label: 'default' });
      return { id, name: String(p.displayName || id), activeModel: act || models[0].id, models };
    });
  return list.length ? list : [{ id: 'antigravity', name: 'Antigravity / Gemini', activeModel: 'default', models: [{ id: 'default', label: 'Active IDE Model' }] }];
}

export function snapshotCreateForm(state) {
  const readVal = (id, fb) => {
    const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
    return el ? el.value : fb;
  };
  const readChk = (id, fb) => {
    const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
    return el ? Boolean(el.checked) : fb;
  };
  state.cp = state.cp || {};
  state.cp.parentDir = readVal('cp-parent-input', state.cp.parentDir);
  state.cp.existingFolderPath = readVal('cp-existing-dir', state.cp.existingFolderPath || '');
  state.cp.adoptExisting = readChk('cp-adopt-existing', Boolean(state.cp.adoptExisting));
  state.cp.displayTitle = readVal('cp-display-title', state.cp.displayTitle || '');
  state.cp.name = readVal('cp-name-input', state.cp.name);
  state.cp.githubRepo = readVal('cp-github-repo', state.cp.githubRepo);
  state.cp.initGitRemote = readChk('cp-init-git', state.cp.initGitRemote !== false);
  state.cp.productType = readVal('cp-product-type', state.cp.productType || 'webapp');
  state.cp.wizardMode = readVal('cp-wizard-mode', state.cp.wizardMode || 'standard');
  state.cp.tier = readVal('cp-tier', state.cp.tier || 'C2');
  state.cp.riskProfile = readVal('cp-risk', state.cp.riskProfile || 'Standard');
  state.cp.ndaLevel = readVal('cp-nda', state.cp.ndaLevel || 'private-cloud-ai-ok');
  state.cp.designArchetype = readVal('cp-design-archetype', state.cp.designArchetype);
  state.cp.identityMode = readVal('cp-identity-mode', state.cp.identityMode || 'bespoke');
  state.cp.leadProviderId = readVal('cp-lead-provider', state.cp.leadProviderId);
  state.cp.leadModelId = readVal('cp-lead-model', state.cp.leadModelId);
  state.cp.brief = readVal('cp-brief', state.cp.brief || '');
  state.cp.refDocsRaw = readVal('cp-ref-docs', state.cp.refDocsRaw || '');
  const specEl = typeof document !== 'undefined' ? document.getElementById('cp-spec-draft') : null;
  if (specEl) state.cp.specDraft = specEl.value;
  state.cp.startDate = readVal('cp-start-date', state.cp.startDate || '');
  state.cp.plannedTasks = readVal('cp-tasks', state.cp.plannedTasks || '');
  state.cp.plannedHours = readVal('cp-hours', state.cp.plannedHours || '');
  state.cp.rateRub = readVal('cp-rate', state.cp.rateRub ?? '1500');
  state.cp.plannedAiUsd = readVal('cp-ai-budget', state.cp.plannedAiUsd || '');
  state.cp.riskBufferPct = readVal('cp-risk-buf', state.cp.riskBufferPct || '');
  state.cp.clientContour = readChk('cp-client-contour', Boolean(state.cp.clientContour));
}

export function clearPendingCommercialHandoff() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem('df-cc-ci-handoff');
    }
  } catch { /* ignore storage errors */ }
}

export function restorePendingCommercialHandoff(state) {
  if (!state) return false;
  state.cp = state.cp || {};
  if (state.cp.name || state.cp.brief) return false;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const raw = window.localStorage.getItem('df-cc-ci-handoff');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return false;
    if (parsed.name) state.cp.name = String(parsed.name).slice(0, 64);
    if (parsed.brief) state.cp.brief = String(parsed.brief).slice(0, 4000);
    if (parsed.tier) state.cp.tier = String(parsed.tier).slice(0, 16);
    if (parsed.preset) state.cp.preset = String(parsed.preset).slice(0, 32);
    return true;
  } catch {
    return false;
  }
}

export function renderCreateProjectView(dashboard = {}, state = {}) {
  restorePendingCommercialHandoff(state);
  const ws = dashboard?.summaries?.['workspace-picker'] || {};
  const kbOk = dashboard?.summaries?.['knowledge-base']?.sharedKb?.vaultStatus === 'connected';
  const cp = state.cp || {};
  const presets = Array.isArray(ws.presets) && ws.presets.length ? ws.presets : PRESETS;
  const selPreset = presets.some((p) => p.id === cp.preset) ? cp.preset : 'webapp';
  const selProfiles = Array.isArray(cp.profiles) ? cp.profiles : (presets.find((p) => p.id === selPreset)?.profiles || ['ts-web', 'py-api']);
  const folderMode = cp.folderMode === 'use_existing_folder' ? 'use_existing_folder' : 'create_in_parent';
  const parentDir = cp.parentDir !== undefined ? cp.parentDir : (ws.defaultParentDir || '');
  const existingDir = cp.existingFolderPath || '';
  const displayTitle = cp.displayTitle || '';
  const name = cp.name || '';
  const isEmptyPreset = selPreset === 'empty' || selProfiles.length === 0;
  const validName = !name || (isEmptyPreset ? /^[a-z0-9][a-z0-9_-]{1,48}$/i.test(name.trim()) : CANONICAL_SLUG_RE.test(name.trim()));
  const suggestedSlug = slugifyProjectName(name || displayTitle || 'my-app');
  const target = folderMode === 'use_existing_folder' ? existingDir : joinPath(parentDir, name);
  const ghRaw = cp.githubRepo || '';
  const ghParsed = parseClientGithubRepo(ghRaw);
  const initGit = cp.initGitRemote !== false;
  const selArch = cp.designArchetype || presets.find((p) => p.id === selPreset)?.archetype || 'industrial-precision';
  const tier = ['C1', 'C2', 'C3'].includes(cp.tier) ? cp.tier : 'C2';
  const risk = ['Lite', 'Standard', 'Full'].includes(cp.riskProfile) ? cp.riskProfile : 'Standard';
  const nda = ['private-cloud-ai-ok', 'strict-local-only', 'public'].includes(cp.ndaLevel) ? cp.ndaLevel : 'private-cloud-ai-ok';
  const productType = cp.productType || (selPreset === 'empty' ? 'webapp' : selPreset);
  const wizardMode = ['lite', 'standard', 'full'].includes(cp.wizardMode) ? cp.wizardMode : 'standard';
  const viewMode = cp.wizardViewMode === 'all' ? 'all' : 'wizard';
  const activeStep = Math.max(1, Math.min(6, Number(cp.activeStep) || 1));
  const fleet = getFleetChoices(dashboard);
  const selProv = fleet.find((f) => f.id === cp.leadProviderId) || fleet[0];
  const selModel = selProv.models.some((m) => m.id === cp.leadModelId) ? cp.leadModelId : selProv.activeModel;
  const rec = cp.recommend || null;
  const interview = rec?.interview || buildWizardInterview({ brief: cp.brief || '', productType, wizardMode, answers: cp.answers || {} });
  const preflight = cp.preflight || null;
  const dry = cp.dryRunPreview || null;
  const tree = rec?.fileTreePreview || buildWizardFileTreePreview({
    slug: name || suggestedSlug,
    profiles: selProfiles,
    clientContour: Boolean(cp.clientContour),
    hasBrief: Boolean(String(cp.brief || '').trim()),
    hasSpec: Boolean(cp.specDraft || rec?.specMarkdown),
    hasUi: selProfiles.includes('ts-web') || selProfiles.includes('flutter-app') || Boolean(cp.specDraft || rec?.specMarkdown),
    hasAdr: Boolean(rec?.adrMarkdown || cp.specDraft),
    hasTasks: Boolean(rec?.starterTasks || cp.specDraft),
  });
  const readiness = evaluateWizardReadiness({
    preflight,
    slug: name || (isEmptyPreset ? '' : ''),
    displayTitle,
    profiles: selProfiles,
    preset: selPreset,
    githubParsed: ghParsed,
    brief: cp.brief || '',
    ndaLevel: nda,
    riskProfile: risk,
    riskFloor: rec?.recommendation?.riskFloor || 'Lite',
    designArchetype: selArch,
    specLintScore: rec?.specLint?.score ?? null,
  });

  const projects = dedupeProjects(Array.isArray(ws.recentWorkspaces) ? ws.recentWorkspaces : [], Array.isArray(ws.discoveredProjects) ? ws.discoveredProjects : []);
  const editingPath = String(cp.editingRepoPath || '').toLowerCase();
  const repoRows = projects.length
    ? projects.slice(0, 12).map((p) => {
      const pPath = String(p.path || '');
      const isEdit = editingPath && editingPath === pPath.toLowerCase();
      const slug = p.githubRepo?.slug || '';
      return `<div class="df-repo-row"><div><strong>${esc(p.name || pPath)}</strong> ${slug ? `<span class="pill pill-ok df-inline-ico">${dfIcon('git-pull-request', { size: 12 })} ${esc(slug)}</span>` : '<span class="pill">GitHub не привязан</span>'}<div class="section-sub mono">${esc(pPath)}</div></div><div class="df-row-gap df-wrap">${isEdit ? `<input class="input mono df-flex-input" id="cp-bind-repo-input" value="${esc(cp.editingRepoDraft ?? slug)}" placeholder="owner/repo или https://github.com/owner/repo" aria-label="GitHub репозиторий для ${esc(p.name || pPath)}"/><button type="button" class="btn btn-sm btn-primary" data-action="cp-save-repo" data-path="${esc(pPath)}">Сохранить</button><button type="button" class="btn btn-sm" data-action="cp-cancel-repo">Отмена</button>` : `<button type="button" class="btn btn-sm" data-action="cp-edit-repo" data-path="${esc(pPath)}" data-slug="${esc(slug)}">${dfIcon('edit', { size: 12 })} ${slug ? 'Изменить repo' : 'Привязать GitHub'}</button>`}</div></div>`;
    }).join('')
    : '<div class="section-sub">Проекты ещё не обнаружены.</div>';

  const stepperHtml = `<nav class="df-wiz-stepper" role="tablist" aria-label="Шаги мастера создания проекта">${WIZARD_STEPS.map((st) => {
    const isActive = viewMode === 'wizard' && st.index === activeStep;
    const isDone = st.index < activeStep;
    return `<button type="button" role="tab" aria-selected="${isActive}" ${isActive ? 'aria-current="step"' : ''} class="df-wiz-step ${isActive ? 'is-active' : (isDone ? 'is-done' : '')}" data-action="cp-set-step" data-step="${st.index}"><span class="df-wiz-step-num">${isDone ? dfIcon('check', { size: 12 }) : esc(st.index)}</span><span class="df-wiz-step-meta"><strong>${esc(st.title)}</strong><span class="section-sub">${esc(st.desc)}</span></span></button>`;
  }).join('')}</nav>`;

  const stepCtx = { cp, folderMode, parentDir, existingDir, displayTitle, name, suggestedSlug, validName, target, ghRaw, ghParsed, initGit, presets, selPreset, selProfiles, tier, risk, nda, productType, wizardMode, fleet, selProv, selModel, selArch, kbOk, rec, interview, preflight, readiness, tree, dry };
  const hide = (idx) => viewMode === 'wizard' && activeStep !== idx;
  const navBar = viewMode === 'wizard'
    ? `<div class="df-wiz-nav"><button type="button" class="btn btn-sm" data-action="cp-step-prev" ${activeStep <= 1 ? 'disabled' : ''}>Назад</button><span class="section-sub mono">Шаг ${esc(activeStep)} из 6 · ${esc(WIZARD_STEPS[activeStep - 1]?.title || '')}</span><button type="button" class="btn btn-sm btn-primary" data-action="cp-step-next" ${activeStep >= 6 ? 'disabled' : ''}>Далее ${dfIcon('arrow-right', { size: 12 })}</button></div>`
    : '';

  return `<div class="df-min-page" data-create-project="workspace"><div class="df-min-head"><div><h2 class="df-h2">Мастер создания проекта</h2><div class="section-sub">6 шагов: папка и Preflight, интервью, стек и NDA, 3 концепта Design Studio DNA, ТЗ/ADR/задачи и светофор готовности.</div></div><div class="df-row-gap df-wrap"><div class="df-mode-switch" role="group" aria-label="Вид мастера"><button type="button" class="df-mode-opt ${viewMode === 'wizard' ? 'is-active' : ''}" data-action="cp-set-view-mode" data-wiz-view="wizard">6 шагов</button><button type="button" class="df-mode-opt ${viewMode === 'all' ? 'is-active' : ''}" data-action="cp-set-view-mode" data-wiz-view="all">Все поля</button></div><button type="button" class="btn btn-sm" data-action="cp-draft-save" title="Сохранить черновик">Сохранить черновик</button><button type="button" class="btn btn-sm" data-action="cp-draft-load" title="Загрузить черновик">Загрузить</button><button type="button" class="btn btn-sm" data-action="cp-draft-clear" title="Очистить черновик">${dfIcon('trash', { size: 12 })}</button><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="projects-factory">Projects Factory ${dfIcon('arrow-right', { size: 12 })}</button></div></div>${renderWizardSuccessCard(cp.lastCreated)}${stepperHtml}${renderStepFolder({ ...stepCtx, hidden: hide(1) })}${renderStepInterview({ ...stepCtx, hidden: hide(2) })}${renderStepStack({ ...stepCtx, hidden: hide(3) })}${renderStepDesign({ ...stepCtx, hidden: hide(4) })}${renderStepBlueprint({ ...stepCtx, hidden: hide(5) })}${renderStepLaunch({ ...stepCtx, hidden: hide(6) })}${navBar}<div class="panel"><div class="panel-head"><div class="panel-title">Привязанные GitHub-репозитории проектов (${projects.length})</div></div><div class="panel-body">${repoRows}</div></div></div>`;
}

function buildDraftPayload(state) {
  const cp = state.cp || {};
  return {
    activeStep: cp.activeStep || 1,
    wizardViewMode: cp.wizardViewMode || 'wizard',
    wizardMode: cp.wizardMode || 'standard',
    folderMode: cp.folderMode || 'create_in_parent',
    parentDir: cp.parentDir || '',
    existingFolderPath: cp.existingFolderPath || '',
    adoptExisting: Boolean(cp.adoptExisting),
    displayTitle: cp.displayTitle || '',
    name: cp.name || '',
    preset: cp.preset || 'webapp',
    productType: cp.productType || 'webapp',
    profiles: Array.isArray(cp.profiles) ? cp.profiles : [],
    tier: cp.tier || 'C2',
    riskProfile: cp.riskProfile || 'Standard',
    ndaLevel: cp.ndaLevel || 'private-cloud-ai-ok',
    designArchetype: cp.designArchetype || 'industrial-precision',
    identityMode: cp.identityMode || 'bespoke',
    githubRepo: cp.githubRepo || '',
    initGitRemote: cp.initGitRemote !== false,
    leadProviderId: cp.leadProviderId || '',
    leadModelId: cp.leadModelId || '',
    brief: cp.brief || '',
    refDocsRaw: cp.refDocsRaw || '',
    answers: cp.answers || {},
    startDate: cp.startDate || '',
    plannedTasks: cp.plannedTasks || '',
    plannedHours: cp.plannedHours || '',
    rateRub: cp.rateRub ?? '1500',
    plannedAiUsd: cp.plannedAiUsd || '',
    riskBufferPct: cp.riskBufferPct || '',
    clientContour: Boolean(cp.clientContour),
  };
}

export async function handleCreateProjectAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  state.cp = state.cp || {};
  if (action === 'cp-set-view-mode') {
    snapshotCreateForm(state);
    state.cp.wizardViewMode = btn.dataset.wizView === 'all' ? 'all' : 'wizard';
    render?.();
    return true;
  }
  if (action === 'cp-set-step') {
    snapshotCreateForm(state);
    state.cp.activeStep = Math.max(1, Math.min(6, Number(btn.dataset.step) || 1));
    state.cp.wizardViewMode = 'wizard';
    render?.();
    return true;
  }
  if (action === 'cp-step-prev') {
    snapshotCreateForm(state);
    state.cp.activeStep = Math.max(1, (Number(state.cp.activeStep) || 1) - 1);
    render?.();
    return true;
  }
  if (action === 'cp-step-next') {
    snapshotCreateForm(state);
    state.cp.activeStep = Math.min(6, (Number(state.cp.activeStep) || 1) + 1);
    render?.();
    return true;
  }
  if (action === 'cp-set-folder-mode') {
    snapshotCreateForm(state);
    state.cp.folderMode = btn.dataset.folderMode === 'use_existing_folder' ? 'use_existing_folder' : 'create_in_parent';
    state.cp.preflight = null;
    state.cp.dryRunPreview = null;
    render?.();
    return true;
  }
  if (action === 'cp-pick-parent') {
    snapshotCreateForm(state);
    const res = await transport.callTool('app_workspace_action', { action: 'pick_folder', folderPath: state.cp.parentDir || '' });
    if (res?.ok && !res.canceled && res.path) { state.cp.parentDir = res.path; state.cp.preflight = null; render?.(); }
    else if (res?.reason) addToast?.(res.reason, 'err');
    return true;
  }
  if (action === 'cp-pick-existing') {
    snapshotCreateForm(state);
    const res = await transport.callTool('app_workspace_action', { action: 'pick_folder', folderPath: state.cp.existingFolderPath || state.cp.parentDir || '' });
    if (res?.ok && !res.canceled && res.path) {
      state.cp.existingFolderPath = res.path;
      const base = String(res.path).split(/[\\/]/).filter(Boolean).pop() || '';
      if (!state.cp.displayTitle && base) state.cp.displayTitle = base;
      if (!state.cp.name && base) state.cp.name = slugifyProjectName(base);
      state.cp.preflight = null;
      render?.();
    } else if (res?.reason) addToast?.(res.reason, 'err');
    return true;
  }
  if (action === 'cp-apply-slug') {
    snapshotCreateForm(state);
    state.cp.name = String(btn.dataset.slug || slugifyProjectName(state.cp.displayTitle || state.cp.name));
    state.cp.preflight = null;
    render?.();
    return true;
  }
  if (action === 'cp-run-preflight') {
    snapshotCreateForm(state);
    const res = await transport.callTool('app_workspace_action', {
      action: 'wizard_preflight',
      folderMode: state.cp.folderMode || 'create_in_parent',
      parentDir: state.cp.parentDir || '',
      existingFolderPath: state.cp.existingFolderPath || '',
      adoptExisting: Boolean(state.cp.adoptExisting),
      name: state.cp.name || '',
      displayTitle: state.cp.displayTitle || '',
      githubRepo: state.cp.githubRepo || '',
      profiles: Array.isArray(state.cp.profiles) ? state.cp.profiles : [],
    });
    state.cp.preflight = res;
    render?.();
    addToast?.(res?.ok ? 'Preflight пройден' : 'Preflight нашёл блокеры', res?.ok ? 'ok' : 'warn');
    return true;
  }
  if (action === 'cp-run-recommend' || action === 'cp-regen-blueprint') {
    snapshotCreateForm(state);
    state.cp.loadingRecommend = true;
    render?.();
    try {
      const res = await transport.callTool('app_workspace_action', {
        action: 'wizard_recommend',
        brief: state.cp.brief || '',
        productType: state.cp.productType || state.cp.preset || 'webapp',
        wizardMode: state.cp.wizardMode || 'standard',
        answers: state.cp.answers || {},
        ndaLevel: state.cp.ndaLevel || 'private-cloud-ai-ok',
        name: state.cp.name || '',
        displayTitle: state.cp.displayTitle || '',
        identityMode: state.cp.identityMode || 'bespoke',
        referenceDocs: parseListInput(state.cp.refDocsRaw),
        clientContour: Boolean(state.cp.clientContour),
      });
      if (res?.ok) {
        state.cp.recommend = res;
        if (action === 'cp-regen-blueprint' || !state.cp.specDraft) {
          state.cp.specDraft = res.specMarkdown || '';
        }
        if (res.recommendation?.designArchetype && !state.cp.designArchetype) {
          state.cp.designArchetype = res.recommendation.designArchetype;
        }
        addToast?.(`Подобран стек (${(res.recommendation?.profiles || []).join(', ')}) и 3 DNA-концепта`, 'ok');
      } else {
        addToast?.(res?.error || 'Не удалось выполнить подбор', 'err');
      }
    } finally {
      state.cp.loadingRecommend = false;
      render?.();
    }
    return true;
  }
  if (action === 'cp-answer-q') {
    snapshotCreateForm(state);
    state.cp.answers = { ...(state.cp.answers || {}), [String(btn.dataset.questionId || '')]: String(btn.dataset.answer || '') };
    render?.();
    return true;
  }
  if (action === 'cp-apply-auto-answers') {
    snapshotCreateForm(state);
    const qs = state.cp.recommend?.interview?.questions
      || buildWizardInterview({ brief: state.cp.brief || '', productType: state.cp.productType || 'webapp', wizardMode: state.cp.wizardMode || 'standard', answers: state.cp.answers || {} }).questions;
    const next = { ...(state.cp.answers || {}) };
    for (const q of qs) {
      if (!next[q.id] && q.recommendedOption) next[q.id] = q.recommendedOption;
    }
    state.cp.answers = next;
    render?.();
    addToast?.('Подставлены рекомендованные ответы', 'ok');
    return true;
  }
  if (action === 'cp-apply-recommended-stack') {
    snapshotCreateForm(state);
    const r = state.cp.recommend?.recommendation;
    if (r) {
      if (Array.isArray(r.profiles)) state.cp.profiles = [...r.profiles];
      if (r.tier) state.cp.tier = r.tier;
      if (r.riskProfile) state.cp.riskProfile = r.riskProfile;
      if (r.designArchetype) state.cp.designArchetype = r.designArchetype;
      if (r.clientContourSuggested) state.cp.clientContour = true;
      state.cp.dryRunPreview = null;
      addToast?.('Рекомендованный стек применён', 'ok');
    }
    render?.();
    return true;
  }
  if (action === 'cp-select-dna-concept') {
    snapshotCreateForm(state);
    state.cp.designArchetype = String(btn.dataset.archetype || 'industrial-precision');
    state.cp.selectedConceptIdx = Number(btn.dataset.conceptIdx) || 0;
    render?.();
    return true;
  }
  if (action === 'cp-draft-save') {
    snapshotCreateForm(state);
    const res = await transport.callTool('app_workspace_action', { action: 'wizard_draft_save', draft: buildDraftPayload(state) });
    addToast?.(res?.ok ? 'Черновик мастера сохранён' : 'Не удалось сохранить черновик', res?.ok ? 'ok' : 'err');
    return true;
  }
  if (action === 'cp-draft-load') {
    const res = await transport.callTool('app_workspace_action', { action: 'wizard_draft_load' });
    if (res?.ok && res.draft) {
      state.cp = { ...state.cp, ...res.draft, preflight: null, dryRunPreview: null };
      render?.();
      addToast?.('Черновик восстановлен', 'ok');
    } else {
      addToast?.('Сохранённого черновика нет', 'warn');
    }
    return true;
  }
  if (action === 'cp-draft-clear') {
    await transport.callTool('app_workspace_action', { action: 'wizard_draft_clear' });
    state.cp = { activeStep: 1, wizardViewMode: state.cp.wizardViewMode || 'wizard' };
    render?.();
    addToast?.('Черновик очищен');
    return true;
  }
  if (action === 'cp-reset-success') {
    state.cp.lastCreated = null;
    state.cp.activeStep = 1;
    render?.();
    return true;
  }
  if (action === 'cp-select-preset') {
    snapshotCreateForm(state);
    const id = btn.dataset.preset || 'webapp';
    const all = state.dashboard?.summaries?.['workspace-picker']?.presets;
    const hit = (Array.isArray(all) && all.length ? all : PRESETS).find((p) => p.id === id);
    state.cp.preset = id;
    if (hit && Array.isArray(hit.profiles)) state.cp.profiles = [...hit.profiles];
    if (hit?.archetype) state.cp.designArchetype = hit.archetype;
    state.cp.dryRunPreview = null;
    render?.();
    return true;
  }
  if (action === 'cp-toggle-profile') {
    snapshotCreateForm(state);
    const pr = btn.dataset.profile || '';
    const cur = Array.isArray(state.cp.profiles) ? state.cp.profiles : ['ts-web', 'py-api'];
    state.cp.profiles = cur.includes(pr) ? cur.filter((x) => x !== pr) : [...cur, pr];
    state.cp.dryRunPreview = null;
    render?.();
    return true;
  }
  if (action === 'cp-edit-repo') {
    snapshotCreateForm(state);
    state.cp.editingRepoPath = String(btn.dataset.path || '');
    state.cp.editingRepoDraft = String(btn.dataset.slug || '');
    render?.();
    return true;
  }
  if (action === 'cp-cancel-repo') {
    state.cp.editingRepoPath = '';
    state.cp.editingRepoDraft = '';
    render?.();
    return true;
  }
  if (action === 'cp-save-repo') {
    const folderPath = String(btn.dataset.path || '').trim();
    const githubRepo = String(document.getElementById('cp-bind-repo-input')?.value || '').trim();
    const parsed = parseClientGithubRepo(githubRepo);
    if (!parsed.ok) { addToast?.('Некорректный GitHub-репозиторий (owner/repo или URL)', 'err'); return true; }
    const res = await transport.callTool('app_workspace_action', { action: 'bind_github_repo', folderPath, githubRepo, initGitRemote: false });
    if (!res?.ok) { addToast?.(res?.reason || 'Не удалось привязать репозиторий', 'err'); return true; }
    state.cp.editingRepoPath = '';
    state.cp.editingRepoDraft = '';
    await refreshDashboard?.(true);
    addToast?.(parsed.slug ? `GitHub привязан: ${parsed.slug}` : 'GitHub-привязка снята');
    return true;
  }
  if (action === 'cp-submit') {
    snapshotCreateForm(state);
    const dryRun = btn.dataset.dryRun === '1';
    const folderMode = state.cp.folderMode === 'use_existing_folder' ? 'use_existing_folder' : 'create_in_parent';
    const parentDir = String(state.cp.parentDir || '').trim();
    const existingFolderPath = String(state.cp.existingFolderPath || '').trim();
    const name = String(state.cp.name || '').trim();
    const ghParsed = parseClientGithubRepo(state.cp.githubRepo || '');
    const isEmpty = state.cp.preset === 'empty' || (Array.isArray(state.cp.profiles) && state.cp.profiles.length === 0);
    if (folderMode === 'use_existing_folder' && !existingFolderPath) { addToast?.('Выберите существующую папку проекта', 'err'); return true; }
    if (folderMode !== 'use_existing_folder' && !parentDir) { addToast?.('Укажите родительскую папку', 'err'); return true; }
    if (!isEmpty && !CANONICAL_SLUG_RE.test(name)) { addToast?.(`Slug: строчный ASCII (например: ${slugifyProjectName(name || state.cp.displayTitle)})`, 'err'); render?.(); return true; }
    if (isEmpty && !/^[a-z0-9][a-z0-9_-]{1,48}$/i.test(name)) { addToast?.('Имя: 2–49 символов (латиница, цифры, - _)', 'err'); render?.(); return true; }
    if (!ghParsed.ok) { addToast?.('Некорректный GitHub-репозиторий (owner/repo или URL)', 'err'); render?.(); return true; }

    const numOpt = (v) => (v !== '' && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined);
    const rec = state.cp.recommend || null;
    const conceptIdx = Number(state.cp.selectedConceptIdx) || 0;
    const designConcept = Array.isArray(rec?.designConcepts) ? (rec.designConcepts[conceptIdx] || rec.designConcepts[0] || null) : null;
    const wizardSpecPack = (rec || state.cp.specDraft) ? {
      wizardMode: state.cp.wizardMode || 'standard',
      specMarkdown: state.cp.specDraft || rec?.specMarkdown || '',
      acceptanceFeature: rec?.acceptanceFeature || '',
      adrMarkdown: rec?.adrMarkdown || '',
      answers: state.cp.answers || {},
      designConcept,
      uiSpec: rec?.uiSpec || null,
    } : undefined;

    const payload = {
      action: 'create_project',
      folderMode,
      parentDir,
      existingFolderPath,
      adoptExisting: Boolean(state.cp.adoptExisting),
      name,
      displayTitle: String(state.cp.displayTitle || name).trim(),
      preset: state.cp.preset || 'webapp',
      productType: state.cp.productType || state.cp.preset || 'webapp',
      wizardMode: state.cp.wizardMode || 'standard',
      identityMode: state.cp.identityMode || 'bespoke',
      designArchetype: state.cp.designArchetype || 'industrial-precision',
      profiles: Array.isArray(state.cp.profiles) ? state.cp.profiles : undefined,
      tier: state.cp.tier || 'C2',
      riskProfile: state.cp.riskProfile || 'Standard',
      ndaLevel: state.cp.ndaLevel || 'private-cloud-ai-ok',
      clientContour: Boolean(state.cp.clientContour),
      githubRepo: String(state.cp.githubRepo || '').trim(),
      initGitRemote: state.cp.initGitRemote !== false,
      leadProviderId: state.cp.leadProviderId || '',
      leadModelId: state.cp.leadModelId || '',
      brief: state.cp.brief || '',
      referenceDocs: parseListInput(state.cp.refDocsRaw),
      ...(wizardSpecPack ? { wizardSpecPack } : {}),
      ...(state.cp.startDate ? { startDate: state.cp.startDate } : {}),
      ...(numOpt(state.cp.plannedTasks) ? { plannedTasks: Math.round(numOpt(state.cp.plannedTasks)) } : {}),
      ...(numOpt(state.cp.plannedHours) ? { plannedHours: numOpt(state.cp.plannedHours) } : {}),
      ...(numOpt(state.cp.rateRub) !== undefined ? { rateRub: numOpt(state.cp.rateRub) } : {}),
      ...(numOpt(state.cp.plannedAiUsd) !== undefined ? { plannedAiUsd: numOpt(state.cp.plannedAiUsd) } : {}),
      ...(numOpt(state.cp.riskBufferPct) !== undefined ? { riskBufferPct: numOpt(state.cp.riskBufferPct) } : {}),
    };
    if (dryRun) {
      const res = await transport.callTool('app_workspace_action', { ...payload, dryRun: true });
      state.cp.dryRunPreview = res;
      render?.();
      addToast?.(res?.ok ? `Dry-Run OK: ${res.targetPath}` : (res?.error || 'Ошибка Dry-Run'), res?.ok ? 'ok' : 'err');
      return true;
    }
    const targetLabel = folderMode === 'use_existing_folder' ? existingFolderPath : joinPath(parentDir, name);
    state.confirmModal = {
      title: `Создать проект «${state.cp.displayTitle || name}»?`,
      message: `Папка ${targetLabel}${ghParsed.slug ? ` · GitHub: ${ghParsed.slug}` : ''} · DNA: ${payload.designArchetype}.`,
      onConfirm: async () => {
        const res = await transport.callTool('app_workspace_action', { ...payload, dryRun: false, confirmAction: true });
        if (!res?.ok) { addToast?.(res?.guidance || res?.error || 'Ошибка создания', 'err'); return; }
        state.cp.lastCreated = res;
        state.cp.dryRunPreview = null;
        state.cp.name = '';
        state.cp.displayTitle = '';
        state.cp.githubRepo = '';
        state.cp.brief = '';
        state.cp.specDraft = undefined;
        clearPendingCommercialHandoff();
        await refreshDashboard?.(true);
        const warns = Array.isArray(res?.warnings) ? res.warnings : [];
        addToast?.(
          warns.length ? `«${name}» создан с предупр.: ${warns.join('; ').slice(0, 100)}` : `Создан «${name}»${ghParsed.slug ? ` (${ghParsed.slug})` : ''}`,
          warns.length ? 'warn' : 'ok',
        );
        render?.();
      },
    };
    render?.();
    return true;
  }
  return false;
}
