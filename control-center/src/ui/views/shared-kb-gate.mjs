import { esc, fmtNum } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const REASON_LABELS = {
  KB_ROOT_NOT_CONFIGURED: 'Путь к общей БЗ ещё не задан.',
  CONFIGURED_KB_ROOT_MISSING: 'Указанная папка или диск не найдены (возможно, носитель отключён или сменилась буква диска).',
  MISSING_VAULT_MANIFEST: 'В папке нет паспорта .kb-vault.json — это не переносная общая БЗ.',
  INVALID_VAULT_MANIFEST: 'Паспорт .kb-vault.json повреждён или имеет неверный vaultRole.',
  VAULT_PROJECT_ID_MISMATCH: 'Найден другой экземпляр общей БЗ (не совпал projectId).',
  CATALOG_PROJECT_ID_MISMATCH: 'Каталог knowledge/catalog.json принадлежит другому projectId, чем паспорт .kb-vault.json.',
  UNSUPPORTED_VAULT_SCHEMA: 'Неподдерживаемая версия схемы knowledge/catalog.json (поддерживаются схемы 1 и 2).',
  MISSING_VAULT_CATALOG: 'В папке отсутствует корректный knowledge/catalog.json.',
  KB_PATH_NOT_DIRECTORY: 'Указанный путь ведёт к файлу, а не к папке.',
  KB_PATH_UNREADABLE: 'Нет доступа на чтение папки.',
  INVALID_KB_PATH: 'Некорректный формат пути.',
};

const WARNING_LABELS = {
  UNC_NETWORK_PATH: 'Сетевой путь (UNC) — возможны задержки и блокировки SQLite.',
  CLOUD_SYNC_FOLDER_RISK: 'Папка похожа на облачную синхронизацию (OneDrive/Dropbox) — возможны конфликты файлов.',
  SYMLINK_OR_JUNCTION_PATH: 'Указан symlink/junction — убедитесь, что он ведёт на локальный NTFS-носитель.',
  MISSING_OR_INVALID_POLICY_LOCK: 'Не найден или повреждён rules/policy-lock.json.',
  READ_ONLY_VAULT: 'Режим только для чтения (запись/триаж будут недоступны).',
};

export function formatSharedKbStatusPill(vaultStatus) {
  if (vaultStatus === 'connected') return '<span class="pill pill-ok">Подключена</span>';
  if (vaultStatus === 'vault_id_mismatch') return '<span class="pill pill-danger">Чужой ID БЗ</span>';
  if (vaultStatus === 'invalid') return '<span class="pill pill-danger">Невалидный vault</span>';
  return '<span class="pill pill-warn">Не подключена</span>';
}

export function shouldShowSharedKbGate(state = {}) {
  if (state.sharedKbModalOpen === true) return true;
  if (state.sharedKbDismissed === true) return false;
  const sh = state.dashboard?.summaries?.['knowledge-base']?.sharedKb;
  if (!sh || !sh.vaultStatus) return false;
  return sh.vaultStatus !== 'connected';
}

function renderPreviewBox(preview) {
  if (!preview) return '';
  const warnList = Array.isArray(preview.warnings) ? preview.warnings : [];
  const warnHtml = warnList.length > 0
    ? `<div class="section-sub u-mt-2 u-warn df-inline-ico">${dfIcon('alert-triangle', { size: 13 })} ${warnList.map((w) => esc(WARNING_LABELS[w] || w)).join(' · ')}</div>`
    : '';
  if (!preview.ok) {
    return `
      <div class="alert-item alert-warn u-mt-3">
        <div>
          <strong>Проверка не пройдена:</strong> ${esc(REASON_LABELS[preview.reason] || preview.reason || 'Ошибка')}
          ${preview.vault?.projectId ? `<div class="section-sub mono">projectId: ${esc(preview.vault.projectId)}</div>` : ''}
          ${warnHtml}
        </div>
      </div>`;
  }
  const v = preview.vault || {};
  return `
    <div class="sub-box u-mt-3">
      <div class="inline-actions u-between u-wrap u-gap-2">
        <strong class="df-inline-ico">${dfIcon('check', { size: 13 })} Паспорт .kb-vault.json подтверждён</strong>
        <span class="pill pill-ok">${esc(v.accessMode || 'read-write')}</span>
      </div>
      <div class="section-sub mono u-mt-1">ID: ${esc(v.projectId)} · Schema v${esc(v.schemaVersion || 2)} · Записей: ${fmtNum(v.recordsCount)} · Inbox: ${fmtNum(v.inboxPendingCount)}</div>
      <div class="section-sub u-mt-1 df-inline-ico">Policy-lock: ${v.policyLockPresent ? `${dfIcon('check', { size: 12 })} OK` : `${dfIcon('alert-triangle', { size: 12 })} отсутствует`}${v.rebindScriptPresent ? ' · Есть REBIND_VAULT.cmd' : ''}</div>
      ${warnHtml}
    </div>`;
}

export function renderSharedKbGateModal(state = {}) {
  const sh = state.dashboard?.summaries?.['knowledge-base']?.sharedKb || {};
  const draftPath = state.sharedKbPathDraft !== undefined ? state.sharedKbPathDraft : (sh.path || '');
  const preview = state.sharedKbPreview || null;
  const candidates = Array.isArray(sh.candidates) ? sh.candidates : [];
  const recent = Array.isArray(sh.recent) ? sh.recent : [];
  const isConnected = sh.vaultStatus === 'connected';
  const reasonText = REASON_LABELS[sh.unavailableReason] || '';
  const kbCaps = Array.isArray(state.dashboard?.hostCapabilities?.kbActions) ? new Set(state.dashboard.hostCapabilities.kbActions) : null;
  const canPick = !kbCaps || kbCaps.has('vault_pick_folder');
  const canConnect = !kbCaps || kbCaps.has('vault_connect');
  const canDisconnect = !kbCaps || kbCaps.has('vault_disconnect');
  const deskDis = (ok) => (ok ? '' : ' disabled title="Недоступно в текущем режиме"');

  return `
    <div class="backdrop center" data-action="shared-kb-dismiss">
      <div class="modal u-modal-680" role="dialog" aria-modal="true" aria-labelledby="shared-kb-gate-title" tabindex="-1">
        <div class="modal-head">
          <div class="inline-actions u-gap-2 u-wrap">
            <strong id="shared-kb-gate-title" class="df-inline-ico">${dfIcon('database', { size: 14 })} Подключение переносной общей Базы знаний</strong>
            ${formatSharedKbStatusPill(sh.vaultStatus)}
          </div>
          <button type="button" class="btn btn-sm" data-action="shared-kb-dismiss" aria-label="Продолжить без общей БЗ">${dfIcon('close', { size: 12 })}</button>
        </div>
        <div class="modal-body">
          ${!isConnected && reasonText ? `<div class="section-sub u-mb-2">${esc(reasonText)}</div>` : ''}
          ${sh.envOverrideActive ? `<div class="alert-item alert-warn u-mb-2"><div>Активна переменная окружения <code>DF_CONTROL_KB_ROOT</code> — она имеет приоритет над сохранённым выбором.</div></div>` : ''}
          <div class="field">
            <label for="shared-kb-path-input">Путь к папке общей БЗ (содержит <code>.kb-vault.json</code> и <code>knowledge/catalog.json</code>)</label>
            <div class="inline-actions u-gap-2 u-wrap">
              <input class="input mono u-flex-240" id="shared-kb-path-input" value="${esc(draftPath)}" placeholder="I:\\...\\0. OBSIDIAN" />
              <button type="button" class="btn btn-sm" data-action="shared-kb-browse"${deskDis(canPick)}>Обзор…</button>
              <button type="button" class="btn btn-sm" data-action="shared-kb-inspect">Проверить</button>
            </div>
          </div>
          ${renderPreviewBox(preview)}
          ${candidates.length > 0 ? `
            <div class="sub-box u-mt-3">
              <div class="section-sub u-mb-2"><strong>Найдены подходящие переносные vault на дисках:</strong> (не подключаются автоматически — подтвердите вручную)</div>
              ${candidates.map((c) => `
                <div class="inline-actions u-between u-gap-2 u-mt-1 u-wrap">
                  <div>
                    <div class="mono u-fs-sm">${esc(c.path)}</div>
                    <div class="section-sub">${esc(c.source)} · Записей: ${fmtNum(c.recordsCount)} · ${esc(String(c.projectId || '').slice(0, 8))}…</div>
                  </div>
                  <button type="button" class="btn btn-sm" data-action="shared-kb-use-path" data-path="${esc(c.path)}">Подставить</button>
                </div>`).join('')}
            </div>` : ''}
          ${recent.length > 0 ? `
            <div class="sub-box u-mt-3">
              <div class="section-sub u-mb-1"><strong>Недавние общие БЗ:</strong></div>
              ${recent.slice(0, 5).map((r) => `
                <div class="inline-actions u-between u-gap-2 u-mt-1 u-wrap">
                  <span class="mono u-fs-sm">${esc(r.path)}</span>
                  <button type="button" class="btn btn-sm" data-action="shared-kb-use-path" data-path="${esc(r.path)}">Выбрать</button>
                </div>`).join('')}
            </div>` : ''}
        </div>
        <div class="modal-foot u-between u-wrap u-gap-2">
          <div class="inline-actions u-gap-2">
            <button type="button" class="btn btn-sm" data-action="shared-kb-dismiss">Продолжить без общей БЗ</button>
            ${isConnected ? `<button type="button" class="btn btn-sm btn-danger" data-action="shared-kb-disconnect"${deskDis(canDisconnect)}>Отключить</button>` : ''}
          </div>
          <button type="button" class="btn btn-sm btn-primary" data-action="shared-kb-connect"${deskDis(canConnect)}>Подключить и сохранить</button>
        </div>
      </div>
    </div>`;
}

export function renderSharedKbLocationCard(sh = {}, hostCaps = null) {
  const isConnected = sh.vaultStatus === 'connected';
  const kbCaps = Array.isArray(hostCaps?.kbActions) ? new Set(hostCaps.kbActions) : null;
  const canRebind = isConnected && Boolean(sh.vault?.rebindScriptPresent) && (!kbCaps || kbCaps.has('vault_rebind'));
  const canOpenGate = !kbCaps || kbCaps.has('vault_connect') || kbCaps.has('vault_inspect');
  return `
    <div class="panel u-mb-3" id="shared-kb-location-panel">
      <div class="panel-head">
        <div class="inline-actions u-gap-2 u-wrap">
          <div class="panel-title df-inline-ico">${dfIcon('database', { size: 14 })} Местоположение общей БЗ</div>
          ${formatSharedKbStatusPill(sh.vaultStatus)}
        </div>
        <div class="inline-actions u-gap-2 u-wrap">
          ${canRebind ? `<button type="button" class="btn btn-sm" data-action="shared-kb-rebind" title="Запустить scripts/rebind-vault.ps1 для текущего vault">${dfIcon('refresh', { size: 12 })} Перепривязать vault</button>` : ''}
          <button type="button" class="btn btn-sm" data-action="shared-kb-open-gate"${canOpenGate ? '' : ' disabled title="Недоступно в текущем режиме"'}>${isConnected ? 'Сменить / Проверить' : 'Подключить общую БЗ'}</button>
        </div>
      </div>
      <div class="panel-body">
        <div class="mono u-fs-sm">${sh.path ? esc(sh.path) : 'Путь не выбран (операции с общей БЗ заблокированы fail-closed)'}</div>
        ${sh.vault?.projectId ? `<div class="section-sub mono u-mt-1">projectId: ${esc(sh.vault.projectId)} · Schema v${esc(sh.vault.schemaVersion || 2)} · ${esc(sh.vault.accessMode || 'read-write')}${sh.anchor?.volumeLabel ? ` · Том: ${esc(sh.anchor.volumeLabel)}` : ''}</div>` : ''}
        ${!isConnected && sh.unavailableReason ? `<div class="section-sub u-mt-1 u-warn df-inline-ico">${dfIcon('alert-triangle', { size: 13 })} ${esc(REASON_LABELS[sh.unavailableReason] || sh.unavailableReason)}</div>` : ''}
      </div>
    </div>`;
}

export function renderSharedKbInboxCard(sh = {}, hostCaps = null) {
  const isConnected = sh.vaultStatus === 'connected';
  if (!isConnected) return '';
  const kbCaps = Array.isArray(hostCaps?.kbActions) ? new Set(hostCaps.kbActions) : null;
  const canTriage = !kbCaps || kbCaps.has('inbox_triage');
  const triageDis = canTriage ? '' : ' disabled title="Только чтение в режиме LAN"';
  const items = Array.isArray(sh.inboxItems) ? sh.inboxItems : [];
  const total = Number.isFinite(Number(sh.inboxPendingCount)) ? Number(sh.inboxPendingCount) : items.length;
  const totalMatching = Number.isFinite(Number(sh.inboxTotalMatching)) ? Number(sh.inboxTotalMatching) : total;
  const offset = Number(sh.inboxOffset) || 0;
  const displayedCount = Number.isFinite(Number(sh.inboxDisplayedCount)) ? Number(sh.inboxDisplayedCount) : items.length;
  const countLabel = totalMatching > items.length || offset > 0
    ? (items.length > 0 ? `${fmtNum(offset + 1)}–${fmtNum(offset + items.length)} из ${fmtNum(totalMatching)}` : `${fmtNum(total)} ожид.`)
    : `${fmtNum(total)} ожид.`;
  const showPager = totalMatching > displayedCount || offset > 0 || Boolean(sh.inboxNextCursor);
  const prevDisabled = offset === 0 || sh.inboxLoading ? ' disabled' : '';
  const nextDisabled = !sh.inboxNextCursor || sh.inboxLoading ? ' disabled' : '';
  const pagerHtml = showPager ? `
          <div class="inline-actions u-gap-2">
            <button type="button" class="btn btn-sm" data-action="shared-kb-inbox-page" data-dir="prev"${prevDisabled}>← Назад</button>
            <button type="button" class="btn btn-sm" data-action="shared-kb-inbox-page" data-dir="next"${nextDisabled}>Вперёд →</button>
          </div>` : '';
  return `
    <div class="panel u-mb-3" id="shared-kb-inbox-panel">
      <div class="panel-head">
        <div class="inline-actions u-gap-2 u-wrap">
          <div class="panel-title">📥 Входящие общей БЗ (inbox)</div>
          <span class="pill ${total > 0 ? 'pill-warn' : 'pill-ok'}">${esc(countLabel)}</span>
          ${pagerHtml}
        </div>
      </div>
      <div class="panel-body">
        ${items.length === 0
          ? '<div class="section-sub">Очередь входящих черновиков пуста.</div>'
          : items.map((it) => `
            <div class="sub-box u-mb-2">
              <div class="inline-actions u-between u-gap-2 u-wrap">
                <div>
                  <strong>${esc(it.title)}</strong>
                  <span class="pill u-ms-2">${esc(it.kind)}</span>
                </div>
                <div class="inline-actions u-gap-2">
                  <button type="button" class="btn btn-sm btn-ok" data-action="shared-kb-inbox-triage" data-id="${esc(it.id)}" data-decision="accept"${triageDis}>Принять</button>
                  <button type="button" class="btn btn-sm btn-danger" data-action="shared-kb-inbox-triage" data-id="${esc(it.id)}" data-decision="reject"${triageDis}>Отклонить</button>
                </div>
              </div>
              <div class="section-sub mono u-mt-1">${esc(it.id)} · автор: ${esc(it.author)}${it.createdAt ? ` · ${esc(it.createdAt)}` : ''}${it.sourceProjectId ? ` · проект: ${esc(it.sourceProjectId)}` : ''}</div>
              ${it.excerpt ? `<div class="section-sub u-mt-1">${esc(it.excerpt)}</div>` : ''}
            </div>`).join('')}
      </div>
    </div>`;
}
