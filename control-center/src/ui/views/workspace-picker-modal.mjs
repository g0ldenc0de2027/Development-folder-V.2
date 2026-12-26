import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const WARN = {
  UNC_NETWORK_PATH: 'Сетевой путь (UNC) — риск задержек и блокировок SQLite.',
  CLOUD_SYNC_FOLDER_RISK: 'Облачная папка (OneDrive/Dropbox) — риск конфликтов WAL.',
  SYMLINK_OR_JUNCTION_PATH: 'Symlink/junction — проверьте, что ведёт на локальный NTFS.',
};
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
const joinPath = (p, n) => { const a = String(p || '').trim().replace(/[\\/]+$/, ''), b = String(n || '').trim(); return a && b ? `${a}${a.includes('\\') || /^[A-Za-z]:/.test(a) ? '\\' : '/'}${b}` : ''; };
const dedupe = (a, b) => { const s = new Set(); return [...a, ...b].filter((p) => { const k = String(p?.path || '').trim().toLowerCase(); if (!k || s.has(k)) return false; s.add(k); return true; }); };
const warnsHtml = (ws) => (ws || []).length ? `<div class="section-sub df-text-warn">${ws.map((w) => esc(WARN[w] || w)).join(' · ')}</div>` : '';

export function renderWorkspacePickerModal(dashboard = {}, state = {}) {
  if (!state.workspaceModalOpen) return '';
  const ws = dashboard?.summaries?.['workspace-picker'] || {};
  const tab = state.wsModalTab === 'create' ? 'create' : 'open';
  const projects = dedupe(Array.isArray(ws.recentWorkspaces) ? ws.recentWorkspaces : [], Array.isArray(ws.discoveredProjects) ? ws.discoveredProjects : []);
  const activeKey = String(ws.activeWorkspacePath || '').trim().toLowerCase();
  const presets = Array.isArray(ws.presets) && ws.presets.length ? ws.presets : PRESETS;
  const draftPath = state.wsPathDraft !== undefined ? state.wsPathDraft : (ws.activeWorkspacePath || '');
  const parentDir = state.wsParentDraft !== undefined ? state.wsParentDraft : (ws.defaultParentDir || '');
  const newName = state.wsNewNameDraft || '', validName = !newName || NAME_RE.test(newName.trim());
  const target = joinPath(parentDir, newName), selPreset = state.wsPreset || 'webapp';
  const selArch = ARCHETYPES.some(([id]) => id === state.wsDesignArchetype) ? state.wsDesignArchetype : (presets.find((p) => p.id === selPreset)?.archetype || 'industrial-precision');
  const selProfiles = Array.isArray(state.wsProfiles) ? state.wsProfiles : ['ts-web', 'py-api'];
  const tier = ['C1', 'C2', 'C3'].includes(state.wsTier) ? state.wsTier : 'C2';
  const risk = ['Lite', 'Full'].includes(state.wsRisk) ? state.wsRisk : 'Lite';
  const nda = ['private-cloud-ai-ok', 'strict-local-only', 'public'].includes(state.wsNda) ? state.wsNda : 'private-cloud-ai-ok';
  const pvw = state.wsInspectPreview, dry = state.wsDryRunPreview, adv = state.viewMode !== 'minimal';

  const openHtml = `<div class="field"><label for="ws-folder-input">Путь к папке проекта</label><div class="df-row-gap df-wrap"><input class="input mono df-flex-input" id="ws-folder-input" value="${esc(draftPath)}" placeholder="I:\\...\\Projects\\my-app"/><button type="button" class="btn btn-sm" data-action="ws-pick-native" data-target="open">Обзор…</button><button type="button" class="btn btn-sm" data-action="ws-inspect">Проверить</button></div></div>${pvw ? `<div class="sub-box df-stack-sm"><strong class="df-inline-ico">${dfIcon(pvw.ok ? 'check-circle' : 'alert-triangle')} ${pvw.ok ? 'Подтверждена' : esc(pvw.reason || 'Ошибка')}</strong> <span class="mono">${esc(pvw.path || '')}</span>${pvw.githubRepo?.slug ? `<div class="section-sub mono">GitHub: <b>${esc(pvw.githubRepo.slug)}</b></div>` : ''}${pvw.markers ? `<div class="section-sub">Git: ${pvw.markers.hasGit ? 'да' : 'нет'} · ТЗ: ${pvw.markers.hasTz ? 'да' : 'нет'} · DF: ${pvw.markers.hasDf ? 'да' : 'нет'}</div>` : ''}${warnsHtml(pvw.warnings)}</div>` : ''}${projects.length ? `<div class="sub-box df-stack-sm"><div class="section-sub"><b>Недавние и найденные (${projects.length}):</b></div>${projects.slice(0, 10).map((p) => { const act = activeKey && String(p.path || '').trim().toLowerCase() === activeKey; return `<div class="df-list-row df-between df-wrap"><div><strong>${esc(p.name || p.path)}</strong> ${act ? '<span class="pill pill-ok">Активный</span> ' : ''}${p.githubRepo?.slug ? `<span class="pill pill-ok">${esc(p.githubRepo.slug)}</span> ` : ''}${p.markers?.hasGit ? '<span class="pill">Git</span> ' : ''}${p.markers?.hasDf ? '<span class="pill pill-info">DF</span>' : ''}<div class="section-sub mono">${esc(p.path || '')}</div></div><button type="button" class="btn btn-sm ${act ? '' : 'btn-primary'}" data-action="ws-open-direct" data-path="${esc(p.path || '')}">${act ? 'Выбрано' : 'Открыть'}</button></div>`; }).join('')}</div>` : ''}`;

  const createHtml = `<div class="field"><label for="ws-parent-input">Родительская папка</label><div class="df-row-gap df-wrap"><input class="input mono df-flex-input" id="ws-parent-input" value="${esc(parentDir)}" placeholder="I:\\...\\Projects"/><button type="button" class="btn btn-sm" data-action="ws-pick-native" data-target="parent">Обзор…</button></div></div><div class="field"><label for="ws-new-name-input">Имя папки (2–49: латиница, цифры, - _)</label><input class="input mono" id="ws-new-name-input" value="${esc(newName)}" placeholder="my-new-app" aria-invalid="${!validName}"/>${!validName ? '<div class="section-sub df-text-danger">Латиница, цифры, - или _ (от 2 символов).</div>' : ''}${target && validName ? `<div class="section-sub mono">Путь: <b>${esc(target)}</b></div>` : ''}</div><div class="field"><label for="ws-github-repo">GitHub-репозиторий (owner/repo или URL)</label><input class="input mono" id="ws-github-repo" value="${esc(state.wsGithubRepoDraft || '')}" placeholder="g0ldenc0de2027/my-new-app"/></div><div class="df-preset-grid">${presets.map((pr) => `<button type="button" class="df-preset-card ${selPreset === pr.id ? 'is-selected' : ''}" data-action="ws-select-preset" data-preset="${esc(pr.id)}"><strong class="df-inline-ico">${dfIcon(pr.icon)} ${esc(pr.title)}</strong><span class="section-sub">${esc(pr.desc)}</span></button>`).join('')}</div><div class="field"><label for="ws-design-archetype">Дизайн-архетип (DF Design Studio — создаст .df-design-dna.json)</label><select class="select" id="ws-design-archetype">${ARCHETYPES.map(([id, lbl]) => `<option value="${id}" ${selArch === id ? 'selected' : ''}>${lbl}</option>`).join('')}</select></div>${adv ? `<div class="field-row df-wrap"><div class="field"><label for="ws-tier">Тир</label><select class="select" id="ws-tier">${['C1', 'C2', 'C3'].map((t) => `<option value="${t}" ${tier === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div><div class="field"><label for="ws-risk">Риск</label><select class="select" id="ws-risk">${['Lite', 'Full'].map((r) => `<option value="${r}" ${risk === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div><div class="field"><label for="ws-nda">NDA</label><select class="select" id="ws-nda">${['private-cloud-ai-ok', 'strict-local-only', 'public'].map((n) => `<option value="${n}" ${nda === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div><div class="df-row-gap df-wrap">${PROFILES.map((pr) => `<button type="button" class="btn btn-sm ${selProfiles.includes(pr) ? 'btn-primary' : ''}" data-action="ws-toggle-profile" data-profile="${pr}">${pr}</button>`).join('')}</div>` : ''}${dry ? `<div class="sub-box df-stack-sm"><strong class="df-inline-ico">${dfIcon(dry.ok ? 'check-circle' : 'alert-triangle')} ${dry.ok ? 'Dry-Run OK' : esc(dry.error || 'Ошибка')}</strong>${dry.targetPath ? `<div class="section-sub mono">${esc(dry.targetPath)}</div>` : ''}${dry.githubRepo?.slug ? `<div class="section-sub mono">GitHub: <b>${esc(dry.githubRepo.slug)}</b></div>` : ''}${dry.designArchetype ? `<div class="section-sub">Design DNA: <strong class="mono">${esc(dry.designArchetype)}</strong></div>` : ''}${warnsHtml(dry.warnings)}</div>` : ''}`;

  return `<div class="backdrop center" data-action="ws-close"><div class="modal df-modal-lg" role="dialog" aria-modal="true" aria-labelledby="modal-title-workspace" tabindex="-1"><div class="modal-head"><strong id="modal-title-workspace" class="df-inline-ico">${dfIcon('folder')} Выбор или создание папки проекта</strong><button type="button" class="btn btn-sm" data-action="ws-close" aria-label="Закрыть">${dfIcon('close')}</button></div><div class="modal-body df-stack-md"><div class="df-row-gap" role="tablist" aria-label="Режим"><button type="button" role="tab" aria-selected="${tab === 'open'}" class="btn btn-sm ${tab === 'open' ? 'btn-primary' : ''}" data-action="ws-set-tab" data-tab="open">Открыть существующую</button><button type="button" role="tab" aria-selected="${tab === 'create'}" class="btn btn-sm ${tab === 'create' ? 'btn-primary' : ''}" data-action="ws-set-tab" data-tab="create">Создать новый проект</button></div>${tab === 'open' ? openHtml : createHtml}</div><div class="modal-foot df-between df-wrap"><button type="button" class="btn btn-sm" data-action="ws-close">Отмена</button><div class="df-row-gap">${tab === 'open' ? '<button type="button" class="btn btn-sm btn-primary" data-action="ws-open-submit">Открыть</button>' : '<button type="button" class="btn btn-sm" data-action="ws-create-submit" data-dry-run="1">Dry-Run</button><button type="button" class="btn btn-sm btn-primary" data-action="ws-create-submit" data-dry-run="0">Создать и открыть</button>'}</div></div></div></div>`;
}

export async function handleWorkspacePickerAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  if (action === 'open-workspace-modal') {
    const ws = state.dashboard?.summaries?.['workspace-picker'] || {};
    Object.assign(state, { workspaceModalOpen: true, wsModalTab: 'open', wsPathDraft: ws.activeWorkspacePath || '', wsParentDraft: ws.defaultParentDir || '', wsInspectPreview: null, wsDryRunPreview: null });
    render?.(); return true;
  }
  if (action === 'ws-close') { state.workspaceModalOpen = false; render?.(); return true; }
  if (action === 'ws-set-tab') { state.wsModalTab = btn.dataset.tab === 'create' ? 'create' : 'open'; render?.(); return true; }
  if (action === 'ws-select-preset') {
    const id = btn.dataset.preset || 'webapp', all = state.dashboard?.summaries?.['workspace-picker']?.presets;
    const hit = (Array.isArray(all) && all.length ? all : PRESETS).find((p) => p.id === id);
    state.wsPreset = id;
    if (hit && Array.isArray(hit.profiles)) state.wsProfiles = [...hit.profiles];
    if (hit?.archetype) state.wsDesignArchetype = hit.archetype;
    state.wsDryRunPreview = null; render?.(); return true;
  }
  if (action === 'ws-toggle-profile') {
    const pr = btn.dataset.profile || '', cur = Array.isArray(state.wsProfiles) ? state.wsProfiles : ['ts-web', 'py-api'];
    state.wsProfiles = cur.includes(pr) ? cur.filter((x) => x !== pr) : [...cur, pr];
    state.wsDryRunPreview = null; render?.(); return true;
  }
  if (action === 'ws-pick-native') {
    const isP = btn.dataset.target === 'parent';
    const init = isP ? (document.getElementById('ws-parent-input')?.value || state.wsParentDraft || '') : (document.getElementById('ws-folder-input')?.value || state.wsPathDraft || '');
    const res = await transport.callTool('app_workspace_action', { action: 'pick_folder', folderPath: init });
    if (res?.ok && !res.canceled && res.path) {
      if (isP) state.wsParentDraft = res.path; else { state.wsPathDraft = res.path; state.wsInspectPreview = res.inspected || null; }
      render?.();
    } else if (res?.reason) addToast?.(res.reason, 'err');
    return true;
  }
  if (action === 'ws-inspect') {
    const p = String(document.getElementById('ws-folder-input')?.value || state.wsPathDraft || '').trim();
    state.wsPathDraft = p; state.wsInspectPreview = await transport.callTool('app_workspace_action', { action: 'inspect_folder', folderPath: p });
    render?.(); return true;
  }
  if (action === 'ws-open-direct' || action === 'ws-open-submit') {
    const p = action === 'ws-open-direct' ? String(btn.dataset.path || '').trim() : String(document.getElementById('ws-folder-input')?.value || state.wsPathDraft || '').trim();
    const res = await transport.callTool('app_workspace_action', { action: 'open_folder', folderPath: p });
    if (!res?.ok) { state.wsInspectPreview = res; render?.(); addToast?.(res?.reason || 'Не удалось открыть папку', 'err'); return true; }
    state.workspaceModalOpen = false; await refreshDashboard?.(true); addToast?.(`Активный проект: ${res.activeWorkspace?.name || p}`); return true;
  }
  if (action === 'ws-create-submit') {
    const dryRun = btn.dataset.dryRun === '1';
    const parentDir = String(document.getElementById('ws-parent-input')?.value || state.wsParentDraft || '').trim();
    const name = String(document.getElementById('ws-new-name-input')?.value || state.wsNewNameDraft || '').trim();
    const tier = document.getElementById('ws-tier')?.value || state.wsTier || 'C2';
    const riskProfile = document.getElementById('ws-risk')?.value || state.wsRisk || 'Lite';
    const ndaLevel = document.getElementById('ws-nda')?.value || state.wsNda || 'private-cloud-ai-ok';
    const designArchetype = document.getElementById('ws-design-archetype')?.value || state.wsDesignArchetype || 'industrial-precision';
    const githubRepo = String(document.getElementById('ws-github-repo')?.value ?? state.wsGithubRepoDraft ?? '').trim();
    Object.assign(state, { wsParentDraft: parentDir, wsNewNameDraft: name, wsGithubRepoDraft: githubRepo, wsTier: tier, wsRisk: riskProfile, wsNda: ndaLevel, wsDesignArchetype: designArchetype });
    if (!parentDir) { addToast?.('Укажите родительскую папку', 'err'); return true; }
    if (!NAME_RE.test(name)) { addToast?.('Имя: 2–49 символов (латиница, цифры, - _)', 'err'); render?.(); return true; }
    const payload = { action: 'create_project', parentDir, name, preset: state.wsPreset || 'webapp', designArchetype, githubRepo, initGitRemote: Boolean(githubRepo), profiles: state.viewMode !== 'minimal' && Array.isArray(state.wsProfiles) ? state.wsProfiles : undefined, tier, riskProfile, ndaLevel };
    if (dryRun) {
      const res = await transport.callTool('app_workspace_action', { ...payload, dryRun: true });
      state.wsDryRunPreview = res; render?.(); addToast?.(res?.ok ? `Dry-Run OK: ${res.targetPath}` : (res?.error || 'Ошибка Dry-Run'), res?.ok ? 'ok' : 'err'); return true;
    }
    state.confirmModal = {
      title: `Создать проект «${name}»?`,
      message: `Папка ${joinPath(parentDir, name)} (пресет: ${payload.preset}, DNA: ${designArchetype}, тир: ${tier}, NDA: ${ndaLevel}).`,
      onConfirm: async () => {
        const res = await transport.callTool('app_workspace_action', { ...payload, dryRun: false, confirmAction: true });
        if (!res?.ok) { addToast?.(res?.error || 'Ошибка создания', 'err'); return; }
        Object.assign(state, { workspaceModalOpen: false, wsDryRunPreview: null, wsNewNameDraft: '', wsGithubRepoDraft: '' });
        await refreshDashboard?.(true);
        const warns = Array.isArray(res?.warnings) ? res.warnings : [];
        addToast?.(warns.length ? `«${name}» создан с предупр.: ${warns.join('; ').slice(0, 100)}` : `Создан и открыт «${name}» (DNA: ${designArchetype})`, warns.length ? 'warn' : 'ok');
      },
    };
    render?.(); return true;
  }
  return false;
}
