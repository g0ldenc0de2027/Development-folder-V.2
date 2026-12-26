import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const PROFILES = ['ts-web', 'py-api', 'go-service', 'flutter-app', 'docker-infra', 'rust-service', 'dotnet-api', 'py-data', 'db-stack'];
const ARCHETYPES = [
  ['ai-agent-workbench', 'AI Agent Workbench'],
  ['industrial-precision', 'Industrial Precision'],
  ['telemetry-finops', 'Telemetry & FinOps'],
  ['clinical-calm', 'Clinical Calm'],
  ['editorial-magazine', 'Editorial Magazine'],
  ['commerce-luxury', 'Commerce Luxury'],
];
const PRESETS = [
  { id: 'site', icon: 'globe', title: 'Сайт', desc: 'HTML/Vite, SEO', profiles: ['ts-web'], archetype: 'editorial-magazine' },
  { id: 'webapp', icon: 'layout-sidebar', title: 'Веб-приложение', desc: 'Web + API + тесты', profiles: ['ts-web', 'py-api'], archetype: 'industrial-precision' },
  { id: 'service', icon: 'terminal', title: 'Сервис / API', desc: 'Python/Node/Go', profiles: ['py-api'], archetype: 'ai-agent-workbench' },
  { id: 'mobile', icon: 'contrast', title: 'Мобильное', desc: 'Flutter', profiles: ['flutter-app'], archetype: 'clinical-calm' },
  { id: 'bot', icon: 'bot', title: 'Бот / CLI', desc: 'Автоматизация', profiles: ['py-api'], archetype: 'ai-agent-workbench' },
  { id: 'empty', icon: 'folder', title: 'Пустая папка', desc: 'С нуля', profiles: [], archetype: 'industrial-precision' },
];
const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,48}$/i;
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

function snapshotCreateForm(state) {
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
  state.cp.name = readVal('cp-name-input', state.cp.name);
  state.cp.githubRepo = readVal('cp-github-repo', state.cp.githubRepo);
  state.cp.initGitRemote = readChk('cp-init-git', state.cp.initGitRemote !== false);
  state.cp.tier = readVal('cp-tier', state.cp.tier || 'C2');
  state.cp.riskProfile = readVal('cp-risk', state.cp.riskProfile || 'Lite');
  state.cp.ndaLevel = readVal('cp-nda', state.cp.ndaLevel || 'private-cloud-ai-ok');
  state.cp.designArchetype = readVal('cp-design-archetype', state.cp.designArchetype);
  state.cp.leadProviderId = readVal('cp-lead-provider', state.cp.leadProviderId);
  state.cp.leadModelId = readVal('cp-lead-model', state.cp.leadModelId);
  state.cp.brief = readVal('cp-brief', state.cp.brief || '');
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
  const parentDir = cp.parentDir !== undefined ? cp.parentDir : (ws.defaultParentDir || '');
  const name = cp.name || '';
  const validName = !name || NAME_RE.test(name.trim());
  const target = joinPath(parentDir, name);
  const ghRaw = cp.githubRepo || '';
  const ghParsed = parseClientGithubRepo(ghRaw);
  const initGit = cp.initGitRemote !== false;
  const selArch = ARCHETYPES.some(([id]) => id === cp.designArchetype)
    ? cp.designArchetype
    : (presets.find((p) => p.id === selPreset)?.archetype || 'industrial-precision');
  const tier = ['C1', 'C2', 'C3'].includes(cp.tier) ? cp.tier : 'C2';
  const risk = ['Lite', 'Full'].includes(cp.riskProfile) ? cp.riskProfile : 'Lite';
  const nda = ['private-cloud-ai-ok', 'strict-local-only', 'public'].includes(cp.ndaLevel) ? cp.ndaLevel : 'private-cloud-ai-ok';
  const fleet = getFleetChoices(dashboard);
  const selProv = fleet.find((f) => f.id === cp.leadProviderId) || fleet[0];
  const selModel = selProv.models.some((m) => m.id === cp.leadModelId) ? cp.leadModelId : selProv.activeModel;
  const dry = cp.dryRunPreview || null;
  const projects = dedupeProjects(Array.isArray(ws.recentWorkspaces) ? ws.recentWorkspaces : [], Array.isArray(ws.discoveredProjects) ? ws.discoveredProjects : []);
  const editingPath = String(cp.editingRepoPath || '').toLowerCase();

  const repoRows = projects.length
    ? projects.slice(0, 12).map((p) => {
      const pPath = String(p.path || '');
      const key = pPath.toLowerCase();
      const isEdit = editingPath && editingPath === key;
      const slug = p.githubRepo?.slug || '';
      return `<div class="df-repo-row"><div><strong>${esc(p.name || pPath)}</strong> ${slug ? `<span class="pill pill-ok df-inline-ico">${dfIcon('git-pull-request', { size: 12 })} ${esc(slug)}</span>` : '<span class="pill">GitHub не привязан</span>'}<div class="section-sub mono">${esc(pPath)}</div></div><div class="df-row-gap df-wrap">${isEdit ? `<input class="input mono df-flex-input" id="cp-bind-repo-input" value="${esc(cp.editingRepoDraft ?? slug)}" placeholder="owner/repo или https://github.com/owner/repo" aria-label="GitHub репозиторий для ${esc(p.name || pPath)}"/><button type="button" class="btn btn-sm btn-primary" data-action="cp-save-repo" data-path="${esc(pPath)}">Сохранить</button><button type="button" class="btn btn-sm" data-action="cp-cancel-repo">Отмена</button>` : `<button type="button" class="btn btn-sm" data-action="cp-edit-repo" data-path="${esc(pPath)}" data-slug="${esc(slug)}">${dfIcon('edit', { size: 12 })} ${slug ? 'Изменить repo' : 'Привязать GitHub'}</button>`}</div></div>`;
    }).join('')
    : '<div class="section-sub">Проекты ещё не обнаружены.</div>';

  const dryHtml = dry ? `<div class="sub-box df-stack-sm"><strong class="df-inline-ico">${dfIcon(dry.ok ? 'check-circle' : 'alert-triangle')} ${dry.ok ? 'Предпросмотр готов (Dry-Run OK)' : esc(dry.error || 'Ошибка Dry-Run')}</strong>${dry.targetPath ? `<div class="section-sub mono">${esc(dry.targetPath)}</div>` : ''}<div class="df-row-gap df-wrap">${dry.designArchetype ? `<span class="pill pill-info">DNA: ${esc(dry.designArchetype)}</span>` : ''}${dry.githubRepo?.slug ? `<span class="pill pill-ok">GitHub: ${esc(dry.githubRepo.slug)}</span>` : '<span class="pill">Без GitHub</span>'}${dry.leadModelId ? `<span class="pill mono">ИИ: ${esc(dry.leadProviderId || '')} / ${esc(dry.leadModelId)}</span>` : ''}${dry.hasBrief ? '<span class="pill pill-ok">spec/BRIEF.md</span>' : ''}</div>${(dry.warnings || []).length ? `<div class="section-sub df-text-warn">${dry.warnings.map((w) => esc(w)).join(' · ')}</div>` : ''}</div>` : '';

  return `<div class="df-min-page" data-create-project="workspace"><div class="df-min-head"><div><h2 class="df-h2">Создать проект</h2><div class="section-sub">Единый мастер: папка, GitHub-репозиторий, стек, DF Design Studio, ведущий ИИ, бриф и план.</div></div><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="projects-factory">Projects Factory ${dfIcon('arrow-right', { size: 12 })}</button></div>

<div class="panel"><div class="panel-head"><div class="panel-title">1. Папка, имя и GitHub-репозиторий</div></div><div class="panel-body df-stack-md"><div class="df-grid-2"><div class="field"><label for="cp-parent-input">Родительская папка</label><div class="df-row-gap"><input class="input mono df-flex-input" id="cp-parent-input" value="${esc(parentDir)}" placeholder="I:\\...\\Projects"/><button type="button" class="btn btn-sm" data-action="cp-pick-parent">Обзор…</button></div></div><div class="field"><label for="cp-name-input">Имя папки проекта (2–49: латиница, цифры, - _)</label><input class="input mono" id="cp-name-input" value="${esc(name)}" placeholder="my-new-app" aria-invalid="${!validName}"/>${!validName ? '<div class="section-sub df-text-danger">Допустимы латиница, цифры, - и _ (от 2 символов).</div>' : ''}${target && validName ? `<div class="section-sub mono">Путь: <b>${esc(target)}</b></div>` : ''}</div></div><div class="field"><label for="cp-github-repo">GitHub-репозиторий проекта (owner/repo, HTTPS или SSH)</label><input class="input mono" id="cp-github-repo" value="${esc(ghRaw)}" placeholder="g0ldenc0de2027/my-new-app" aria-invalid="${!ghParsed.ok}"/>${!ghParsed.ok ? '<div class="section-sub df-text-danger">Укажите корректный GitHub-репозиторий: owner/repo или https://github.com/owner/repo</div>' : (ghParsed.slug ? `<div class="section-sub mono df-text-ok">origin → ${esc(ghParsed.url)}</div>` : '<div class="section-sub">У каждого проекта свой репозиторий — можно задать сейчас или позже в списке ниже.</div>')}<label class="df-checkbox-row"><input type="checkbox" id="cp-init-git" ${initGit ? 'checked' : ''}/><span>Инициализировать Git и привязать remote origin автоматически</span></label></div><div class="df-preset-grid">${presets.map((pr) => `<button type="button" class="df-preset-card ${selPreset === pr.id ? 'is-selected' : ''}" data-action="cp-select-preset" data-preset="${esc(pr.id)}"><strong class="df-inline-ico">${dfIcon(pr.icon)} ${esc(pr.title)}</strong><span class="section-sub">${esc(pr.desc)}</span></button>`).join('')}</div></div></div>

<div class="panel"><div class="panel-head"><div class="panel-title">2. Стек, надёжность и дизайн-система</div></div><div class="panel-body df-stack-md"><div class="df-row-gap df-wrap">${PROFILES.map((pr) => `<button type="button" class="btn btn-sm ${selProfiles.includes(pr) ? 'btn-primary' : ''}" data-action="cp-toggle-profile" data-profile="${pr}">${pr}</button>`).join('')}</div><div class="df-grid-4"><div class="field"><label for="cp-tier">Tier надёжности</label><select class="select" id="cp-tier">${['C1', 'C2', 'C3'].map((t) => `<option value="${t}" ${tier === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div><div class="field"><label for="cp-risk">Risk Profile</label><select class="select" id="cp-risk">${['Lite', 'Full'].map((r) => `<option value="${r}" ${risk === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div><div class="field"><label for="cp-nda">NDA</label><select class="select" id="cp-nda">${['private-cloud-ai-ok', 'strict-local-only', 'public'].map((n) => `<option value="${n}" ${nda === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div><div class="field"><label for="cp-design-archetype">Архетип Design Studio</label><select class="select" id="cp-design-archetype">${ARCHETYPES.map(([id, lbl]) => `<option value="${id}" ${selArch === id ? 'selected' : ''}>${lbl}</option>`).join('')}</select></div></div></div></div>

<div class="panel"><div class="panel-head"><div class="panel-title">3. База знаний, ведущий ИИ и стартовый бриф</div><button type="button" class="btn btn-sm ${kbOk ? 'btn-ok' : 'btn-warn'}" data-action="shared-kb-open-gate">${dfIcon('database', { size: 12 })} ${kbOk ? 'БЗ подключена' : 'Подключить БЗ'}</button></div><div class="panel-body df-stack-md"><div class="df-grid-2"><div class="field"><label for="cp-lead-provider">Ведущий ИИ на старт</label><select class="select" id="cp-lead-provider">${fleet.map((f) => `<option value="${esc(f.id)}" ${f.id === selProv.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div><div class="field"><label for="cp-lead-model">Стартовая модель</label><div class="df-row-gap"><select class="select df-flex-input" id="cp-lead-model">${selProv.models.map((m) => `<option value="${esc(m.id)}" ${m.id === selModel ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select><button type="button" class="btn btn-sm" data-action="probe-fleet" title="Обновить список моделей" aria-label="Обновить список моделей">${dfIcon('refresh', { size: 12 })}</button></div></div></div><div class="field"><label for="cp-brief">Краткий бриф / стартовое ТЗ (сохранится в spec/BRIEF.md)</label><textarea class="input" id="cp-brief" rows="3" placeholder="Опишите цель проекта, ключевой функционал и критерии приёмки...">${esc(cp.brief || '')}</textarea></div></div></div>

<details class="sub-box"><summary class="df-details-summary">4. План сроков, бюджет ИИ и клиентский контур (опционально)</summary><div class="df-stack-md"><div class="df-grid-4"><div class="field"><label for="cp-start-date">Старт</label><input class="input" type="date" id="cp-start-date" value="${esc(cp.startDate || '')}"/></div><div class="field"><label for="cp-tasks">Задач (план)</label><input class="input mono" type="number" min="1" id="cp-tasks" value="${esc(cp.plannedTasks || '')}" placeholder="авто"/></div><div class="field"><label for="cp-hours">Часов (план)</label><input class="input mono" type="number" min="1" step="0.5" id="cp-hours" value="${esc(cp.plannedHours || '')}" placeholder="авто"/></div><div class="field"><label for="cp-rate">Ставка (₽/ч)</label><input class="input mono" type="number" min="0" id="cp-rate" value="${esc(cp.rateRub ?? '1500')}"/></div></div><div class="df-grid-2"><div class="field"><label for="cp-ai-budget">Бюджет ИИ ($)</label><input class="input mono" type="number" min="0" step="10" id="cp-ai-budget" value="${esc(cp.plannedAiUsd || '')}" placeholder="авто"/></div><div class="field"><label for="cp-risk-buf">Резерв риска (%)</label><input class="input mono" type="number" min="0" max="100" id="cp-risk-buf" value="${esc(cp.riskBufferPct || '')}" placeholder="авто"/></div></div><label class="df-checkbox-row"><input type="checkbox" id="cp-client-contour" ${cp.clientContour ? 'checked' : ''}/><span>Включить клиентский контур (SOW, оферта, акт приёмки, Change Order)</span></label></div></details>

${dryHtml}

<div class="panel"><div class="panel-body df-between df-wrap"><span class="section-sub">Создаст папку, <code>.df-design-dna.json</code>, <code>.df-project-meta.json</code>${ghParsed.slug ? ', привяжет GitHub <code>origin</code>' : ''}.</span><div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm" data-action="open-spec-studio">${dfIcon('file-code', { size: 12 })} Собрать ТЗ в Spec Studio</button><button type="button" class="btn btn-sm" data-action="cp-submit" data-dry-run="1">Предпросмотр (Dry-Run)</button><button type="button" class="btn btn-sm btn-primary" data-action="cp-submit" data-dry-run="0">Создать и открыть проект</button></div></div></div>

<div class="panel"><div class="panel-head"><div class="panel-title">Привязанные GitHub-репозитории проектов (${projects.length})</div></div><div class="panel-body">${repoRows}</div></div></div>`;
}

export async function handleCreateProjectAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  state.cp = state.cp || {};
  if (action === 'cp-pick-parent') {
    snapshotCreateForm(state);
    const res = await transport.callTool('app_workspace_action', { action: 'pick_folder', folderPath: state.cp.parentDir || '' });
    if (res?.ok && !res.canceled && res.path) { state.cp.parentDir = res.path; render?.(); }
    else if (res?.reason) addToast?.(res.reason, 'err');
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
    const parentDir = String(state.cp.parentDir || '').trim();
    const name = String(state.cp.name || '').trim();
    const ghParsed = parseClientGithubRepo(state.cp.githubRepo || '');
    if (!parentDir) { addToast?.('Укажите родительскую папку', 'err'); return true; }
    if (!NAME_RE.test(name)) { addToast?.('Имя: 2–49 символов (латиница, цифры, - _)', 'err'); render?.(); return true; }
    if (!ghParsed.ok) { addToast?.('Некорректный GitHub-репозиторий (owner/repo или URL)', 'err'); render?.(); return true; }
    const numOpt = (v) => (v !== '' && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined);
    const payload = {
      action: 'create_project',
      parentDir,
      name,
      preset: state.cp.preset || 'webapp',
      designArchetype: state.cp.designArchetype || 'industrial-precision',
      profiles: Array.isArray(state.cp.profiles) ? state.cp.profiles : undefined,
      tier: state.cp.tier || 'C2',
      riskProfile: state.cp.riskProfile || 'Lite',
      ndaLevel: state.cp.ndaLevel || 'private-cloud-ai-ok',
      clientContour: Boolean(state.cp.clientContour),
      githubRepo: String(state.cp.githubRepo || '').trim(),
      initGitRemote: state.cp.initGitRemote !== false,
      leadProviderId: state.cp.leadProviderId || '',
      leadModelId: state.cp.leadModelId || '',
      brief: state.cp.brief || '',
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
    state.confirmModal = {
      title: `Создать проект «${name}»?`,
      message: `Папка ${joinPath(parentDir, name)}${ghParsed.slug ? ` · GitHub: ${ghParsed.slug}` : ''} · DNA: ${payload.designArchetype}.`,
      onConfirm: async () => {
        const res = await transport.callTool('app_workspace_action', { ...payload, dryRun: false, confirmAction: true });
        if (!res?.ok) { addToast?.(res?.error || 'Ошибка создания', 'err'); return; }
        state.cp.dryRunPreview = null;
        state.cp.name = '';
        state.cp.githubRepo = '';
        state.cp.brief = '';
        clearPendingCommercialHandoff();
        state.createProjectMode = false;
        state.minimalTab = 'projects';
        await refreshDashboard?.(true);
        const warns = Array.isArray(res?.warnings) ? res.warnings : [];
        addToast?.(
          warns.length ? `«${name}» создан с предупр.: ${warns.join('; ').slice(0, 100)}` : `Создан «${name}»${ghParsed.slug ? ` (${ghParsed.slug})` : ''}`,
          warns.length ? 'warn' : 'ok',
        );
      },
    };
    render?.();
    return true;
  }
  return false;
}
