import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const ERR_LABELS = {
  EMPTY_BACKUP_PATH: 'Укажите путь к папке для бэкапов.',
  INVALID_BACKUP_PATH: 'Некорректный путь к папке.',
  UNC_NETWORK_PATH: 'Сетевые пути (UNC) запрещены для локальных бэкапов.',
  PATH_NOT_DIRECTORY: 'Указанный путь ведёт к файлу, а не к папке.',
  SYMLINK_OR_JUNCTION_PATH: 'Symlink/junction запрещены — выберите реальную локальную папку.',
  BACKUP_DIR_INSIDE_REPO: 'Нельзя хранить бэкапы внутри Git-репозитория.',
  BACKUP_DIR_INSIDE_PROJECT: 'Нельзя хранить бэкапы внутри папки проекта.',
  PARENT_VOLUME_UNAVAILABLE: 'Родительский диск или папка недоступны.',
};
const WARN_LABELS = {
  DIR_WILL_BE_CREATED: 'Папка не существует и будет создана автоматически.',
  CLOUD_SYNC_FOLDER_RISK: 'Облачная папка (OneDrive/Dropbox) — риск конфликтов архивов.',
  SAME_VOLUME_AS_PROJECT: 'Тот же диск, что и проект — при отказе диска пострадают оба.',
  LOW_DISK_SPACE: 'Мало свободного места на диске (менее 10 ГБ).',
  CRITICAL_DISK_SPACE: 'Критически мало свободного места на диске (менее 2 ГБ).',
};
const SRC_LABELS = {
  project_override: 'Индивидуальная',
  global_subfolder: 'Общая + подпапка',
  default_subfolder: 'По умолчанию + подпапка',
  global: 'Общая',
  default: 'По умолчанию',
  unconfigured: 'Не задана',
};

const boundDraftStates = new WeakSet();

export function syncBackupFolderDraft(state, target) {
  if (!state || !target) return false;
  if (target.id === 'bak-global-input') { state.bakGlobalDraft = target.value; return true; }
  if (target.id === 'bak-proj-input') { state.bakProjDraft = target.value; return true; }
  if (target.id === 'bak-override-target') { state.bakOverrideTarget = target.value; return true; }
  if (target.id === 'bak-use-subfolders') { state.bakUseSubfolders = Boolean(target.checked); return true; }
  return false;
}

function ensureBackupFolderDraftBinding(state) {
  if (typeof document === 'undefined' || !state || typeof state !== 'object' || boundDraftStates.has(state)) return;
  boundDraftStates.add(state);
  const onDraftEvent = (ev) => {
    if (!state.backupFolderModalOpen) return;
    syncBackupFolderDraft(state, ev.target);
  };
  document.addEventListener('input', onDraftEvent);
  document.addEventListener('change', onDraftEvent);
}

function renderInspectionBox(info) {
  if (!info) return '';
  const ok = Boolean(info.ok);
  const title = ok ? 'Папка доступна' : (ERR_LABELS[info.errorCode] || info.errorCode || 'Ошибка проверки');
  const icon = ok ? (info.warnings?.length ? 'alert-triangle' : 'check-circle') : 'alert-triangle';
  const disk = info.freeGb != null
    ? `${info.freeGb} / ${info.totalGb ?? '?'} ГБ свободно${info.volumeRoot ? ` (${info.volumeRoot})` : ''}`
    : 'Размер диска не определён';
  const meta = ok
    ? `Архивов .zip: ${info.archiveCount ?? 0} · ${disk} · Автопилот: ${info.hasAutopilotLog ? 'да' : 'нет'} · Ключи: ${info.hasSigningKeys ? 'да' : 'нет'}`
    : (info.path || '');
  const warns = Array.isArray(info.warnings) && info.warnings.length
    ? `<div class="section-sub df-text-warn">${info.warnings.map((w) => esc(WARN_LABELS[w] || w)).join(' · ')}</div>`
    : '';
  return `<div class="sub-box df-stack-sm"><strong class="df-inline-ico">${dfIcon(icon)} ${esc(title)}</strong><div class="section-sub mono">${esc(meta)}</div>${ok && info.path ? `<div class="section-sub mono">${esc(info.path)}</div>` : ''}${warns}</div>`;
}

export function renderBackupFolderModal(dashboard = {}, state = {}) {
  if (!state.backupFolderModalOpen) return '';
  ensureBackupFolderDraftBinding(state);
  const bh = dashboard?.summaries?.['backup-handover'] || {};
  const settings = bh.backupSettings || {};
  const targets = Array.isArray(bh.targets) ? bh.targets : [];
  const tab = state.bakModalTab === 'project' ? 'project' : 'global';
  const globalDraft = state.bakGlobalDraft !== undefined ? state.bakGlobalDraft : (settings.globalDir || bh.effectiveGlobalDir || '');
  const useSubfolders = state.bakUseSubfolders !== undefined ? Boolean(state.bakUseSubfolders) : (settings.useProjectSubfolders !== false);
  const gInfo = state.bakInspectPreview || bh.folderInspection || null;
  const recent = Array.isArray(settings.recentDirs) ? settings.recentDirs.slice(0, 6) : [];
  const autoSync = bh.autopilotSync || null;

  const selTargetId = state.bakOverrideTarget || state.selectedEngTarget || targets[0]?.id || 'v2:main';
  const perTarget = bh.perTargetDirs?.[selTargetId] || {};
  const existingOv = settings.projectOverrides?.[String(selTargetId).toLowerCase()] || '';
  const projDraft = state.bakProjDraft !== undefined ? state.bakProjDraft : existingOv;
  const pInfo = state.bakProjInspectPreview || null;

  const globalHtml = `<div class="field"><label for="bak-global-input">Общая папка для бэкапов</label><div class="df-row-gap df-wrap"><input class="input mono df-flex-input" id="bak-global-input" value="${esc(globalDraft)}" placeholder="I:\\Backups"/><button type="button" class="btn btn-sm" data-action="bak-pick-native" data-scope="global">${dfIcon('folder', { size: 12 })} Обзор…</button><button type="button" class="btn btn-sm" data-action="bak-inspect" data-scope="global">${dfIcon('shield-check', { size: 12 })} Проверить</button></div><div class="section-sub">По умолчанию: <span class="mono">${esc(bh.defaultBackupsDir || 'не определена')}</span></div></div>`
    + `<label class="inline-actions"><input type="checkbox" id="bak-use-subfolders" ${useSubfolders ? 'checked' : ''} /> <span>Создавать отдельные подпапки для каждого проекта</span></label>`
    + renderInspectionBox(gInfo)
    + (autoSync?.found ? `<div class="sub-box df-between df-wrap"><div><strong class="df-inline-ico">${dfIcon('refresh', { size: 12 })} studio-autopilot.ps1</strong><div class="section-sub mono">Сейчас: ${esc(autoSync.currentScriptDir || '—')} → Цель: ${esc(autoSync.targetDir || '—')}</div></div><div class="df-row-gap"><span class="pill ${autoSync.inSync ? 'pill-ok' : 'pill-warn'}">${autoSync.inSync ? 'Синхронизирован' : 'Расходится'}</span>${autoSync.inSync ? '' : `<button type="button" class="btn btn-sm btn-primary" data-action="bak-sync-autopilot">Синхронизировать</button>`}</div></div>` : '')
    + (recent.length ? `<div class="sub-box df-stack-sm"><div class="section-sub"><b>Недавние папки (${recent.length}):</b></div>${recent.map((r) => `<div class="df-list-row df-between df-wrap"><div class="mono section-sub"><strong>${esc(r.label || r.path)}</strong> — ${esc(r.path)}</div><button type="button" class="btn btn-sm" data-action="bak-apply-recent" data-path="${esc(r.path)}">Выбрать</button></div>`).join('')}</div>` : '');

  const projectHtml = `<div class="field"><label for="bak-override-target">Проект / рабочая копия</label><select class="select" id="bak-override-target">${targets.map((t) => `<option value="${esc(t.id)}" ${t.id === selTargetId ? 'selected' : ''}>${esc(t.label || t.id)}</option>`).join('')}</select></div>`
    + `<div class="sub-box df-between df-wrap"><div class="section-sub mono">Итоговый путь: <strong>${esc(perTarget.dir || '—')}</strong></div><span class="pill ${perTarget.source === 'project_override' ? 'pill-info' : ''}">${esc(SRC_LABELS[perTarget.source] || perTarget.source || '—')}</span></div>`
    + `<div class="field"><label for="bak-proj-input">Своя папка для выбранного проекта</label><div class="df-row-gap df-wrap"><input class="input mono df-flex-input" id="bak-proj-input" value="${esc(projDraft)}" placeholder="Оставьте пустым для общей папки"/><button type="button" class="btn btn-sm" data-action="bak-pick-native" data-scope="project">${dfIcon('folder', { size: 12 })} Обзор…</button><button type="button" class="btn btn-sm" data-action="bak-inspect" data-scope="project">${dfIcon('shield-check', { size: 12 })} Проверить</button></div></div>`
    + renderInspectionBox(pInfo);

  const footBtns = tab === 'global'
    ? `<button type="button" class="btn btn-sm" data-action="bak-reset-global">Сбросить по умолчанию</button><div class="df-row-gap"><button type="button" class="btn btn-sm" data-action="bak-close">Отмена</button><button type="button" class="btn btn-sm btn-primary" data-action="bak-save-global">Сохранить</button></div>`
    : `<button type="button" class="btn btn-sm" data-action="bak-reset-project">Сбросить к общей</button><div class="df-row-gap"><button type="button" class="btn btn-sm" data-action="bak-close">Отмена</button><button type="button" class="btn btn-sm btn-primary" data-action="bak-save-project">Сохранить для проекта</button></div>`;

  return `<div class="backdrop center" data-action="bak-close"><div class="modal df-modal-lg" role="dialog" aria-modal="true" aria-labelledby="modal-title-backup-folder" tabindex="-1"><div class="modal-head"><strong id="modal-title-backup-folder" class="df-inline-ico">${dfIcon('database')} Папка для бэкапов</strong><button type="button" class="btn btn-sm" data-action="bak-close" aria-label="Закрыть">${dfIcon('close')}</button></div><div class="modal-body df-stack-md"><div class="df-row-gap" role="tablist" aria-label="Область настройки"><button type="button" role="tab" aria-selected="${tab === 'global'}" class="btn btn-sm ${tab === 'global' ? 'btn-primary' : ''}" data-action="bak-set-tab" data-tab="global">Общая папка</button><button type="button" role="tab" aria-selected="${tab === 'project'}" class="btn btn-sm ${tab === 'project' ? 'btn-primary' : ''}" data-action="bak-set-tab" data-tab="project">Для проекта</button></div>${tab === 'global' ? globalHtml : projectHtml}</div><div class="modal-foot df-between df-wrap">${footBtns}</div></div></div>`;
}

export function openBackupFolderModalState(state) {
  const bh = state.dashboard?.summaries?.['backup-handover'] || {};
  const settings = bh.backupSettings || {};
  const selTarget = state.selectedEngTarget || bh.targets?.[0]?.id || 'v2:main';
  Object.assign(state, {
    backupFolderModalOpen: true,
    bakModalTab: 'global',
    bakGlobalDraft: settings.globalDir || bh.effectiveGlobalDir || '',
    bakUseSubfolders: settings.useProjectSubfolders !== false,
    bakOverrideTarget: selTarget,
    bakProjDraft: settings.projectOverrides?.[String(selTarget).toLowerCase()] || '',
    bakInspectPreview: bh.folderInspection || null,
    bakProjInspectPreview: null,
  });
}

export async function handleBackupFolderAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  ensureBackupFolderDraftBinding(state);
  const bh = state.dashboard?.summaries?.['backup-handover'] || {};
  if (action === 'open-backup-folder-modal') {
    openBackupFolderModalState(state);
    render?.();
    return true;
  }
  if (action === 'bak-close') { state.backupFolderModalOpen = false; render?.(); return true; }
  if (action === 'bak-set-tab') { state.bakModalTab = btn.dataset.tab === 'project' ? 'project' : 'global'; render?.(); return true; }
  if (action === 'bak-apply-recent') {
    const p = String(btn.dataset.path || '').trim();
    if (!p) return true;
    state.bakGlobalDraft = p;
    state.bakInspectPreview = await transport.callTool('app_backup_action', { action: 'inspect_folder', folderPath: p });
    render?.();
    return true;
  }
  if (action === 'bak-pick-native') {
    const isProj = btn.dataset.scope === 'project';
    const cur = isProj
      ? (document.getElementById('bak-proj-input')?.value || state.bakProjDraft || '')
      : (document.getElementById('bak-global-input')?.value || state.bakGlobalDraft || '');
    const res = await transport.callTool('app_backup_action', { action: 'pick_folder', folderPath: cur });
    if (res?.ok && !res.canceled && res.path) {
      if (isProj) { state.bakProjDraft = res.path; state.bakProjInspectPreview = res.inspected || null; }
      else { state.bakGlobalDraft = res.path; state.bakInspectPreview = res.inspected || null; }
      render?.();
    } else if (res?.reason) addToast?.(res.reason, 'err');
    return true;
  }
  if (action === 'bak-inspect') {
    const isProj = btn.dataset.scope === 'project';
    const p = String(document.getElementById(isProj ? 'bak-proj-input' : 'bak-global-input')?.value || (isProj ? state.bakProjDraft : state.bakGlobalDraft) || '').trim();
    const res = await transport.callTool('app_backup_action', { action: 'inspect_folder', folderPath: p });
    if (isProj) { state.bakProjDraft = p; state.bakProjInspectPreview = res; }
    else { state.bakGlobalDraft = p; state.bakInspectPreview = res; }
    render?.();
    return true;
  }
  if (action === 'bak-save-global') {
    const folderPath = String(document.getElementById('bak-global-input')?.value ?? state.bakGlobalDraft ?? '').trim();
    const subEl = document.getElementById('bak-use-subfolders');
    const useProjectSubfolders = subEl ? Boolean(subEl.checked) : Boolean(state.bakUseSubfolders);
    const res = await transport.callTool('app_backup_action', { action: 'set_backup_folder', scope: 'global', folderPath, useProjectSubfolders });
    if (!res?.ok) {
      state.bakInspectPreview = res?.inspected || state.bakInspectPreview;
      render?.();
      addToast?.(ERR_LABELS[res?.errorCode] || res?.errorCode || 'Не удалось сохранить папку бэкапов', 'err');
      return true;
    }
    state.bakGlobalDraft = res.path || folderPath;
    state.bakInspectPreview = res.inspected || null;
    await refreshDashboard?.(true);
    addToast?.('Общая папка бэкапов сохранена');
    return true;
  }
  if (action === 'bak-reset-global' || action === 'bak-reset-project') {
    const isProj = action === 'bak-reset-project';
    const targetId = isProj ? (document.getElementById('bak-override-target')?.value || state.bakOverrideTarget || 'v2:main') : '';
    const res = await transport.callTool('app_backup_action', { action: 'reset_backup_folder', scope: isProj ? 'project' : 'global', ...(isProj ? { targetId } : {}) });
    if (!res?.ok) { addToast?.(res?.errorCode || 'Ошибка сброса', 'err'); return true; }
    if (isProj) { state.bakProjDraft = ''; state.bakProjInspectPreview = null; } else { state.bakGlobalDraft = res.defaultBackupsDir || ''; state.bakInspectPreview = null; }
    await refreshDashboard?.(true);
    addToast?.(isProj ? `${targetId}: общая папка` : 'Сброшено на дефолт');
    return true;
  }
  if (action === 'bak-save-project') {
    const targetId = document.getElementById('bak-override-target')?.value || state.bakOverrideTarget || 'v2:main';
    const folderPath = String(document.getElementById('bak-proj-input')?.value ?? state.bakProjDraft ?? '').trim();
    if (!folderPath) {
      const resetRes = await transport.callTool('app_backup_action', { action: 'reset_backup_folder', scope: 'project', targetId });
      if (!resetRes?.ok) { addToast?.(resetRes?.errorCode || 'Ошибка сброса', 'err'); return true; }
      state.bakProjDraft = '';
      state.bakProjInspectPreview = null;
      await refreshDashboard?.(true);
      addToast?.(`${targetId}: общая папка`);
      return true;
    }
    const res = await transport.callTool('app_backup_action', { action: 'set_backup_folder', scope: 'project', targetId, folderPath });
    if (!res?.ok) {
      state.bakProjInspectPreview = res?.inspected || state.bakProjInspectPreview;
      render?.();
      addToast?.(ERR_LABELS[res?.errorCode] || res?.errorCode || 'Не удалось сохранить папку проекта', 'err');
      return true;
    }
    state.bakProjDraft = res.path || folderPath;
    state.bakProjInspectPreview = res.inspected || null;
    await refreshDashboard?.(true);
    addToast?.(`Папка ${targetId} сохранена`);
    return true;
  }
  if (action === 'bak-sync-autopilot') {
    const dir = bh.effectiveGlobalDir || state.bakGlobalDraft || '';
    state.confirmModal = {
      title: 'Синхронизировать studio-autopilot.ps1?',
      message: `Скрипт автопилота будет обновлён на папку «${dir}» с предварительным созданием резервной копии .bak.`,
      onConfirm: async () => {
        const res = await transport.callTool('app_backup_action', { action: 'sync_autopilot', confirmAction: true });
        if (!res?.ok) { addToast?.(res?.errorCode || 'Ошибка синхронизации автопилота', 'err'); return; }
        await refreshDashboard?.(true);
        addToast?.('Автопилот бэкапов синхронизирован (.bak сохранён)');
      },
    };
    render?.();
    return true;
  }
  return false;
}
