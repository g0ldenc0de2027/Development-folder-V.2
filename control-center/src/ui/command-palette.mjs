import { esc } from './components.mjs';

export function buildCommandPaletteItems(dashboard) {
  if (!dashboard) return [];
  const items = [];

  for (const mod of dashboard.modules || []) {
    items.push({
      id: `tab:${mod.id}`,
      label: `Перейти: ${mod.title}`,
      meta: mod.shortTitle || mod.group,
      kind: 'switch-tab',
      tab: mod.id,
    });
  }

  items.push(
    { id: 'act:probe', label: 'Команда: Опросить живые каталоги ИИ и квоты', meta: 'Fleet', kind: 'quick-tool', tool: 'app_probe_fleet' },
    { id: 'act:usage', label: 'Команда: Пересчитать токены и стоимость (Сегодня/7д/30д)', meta: 'Usage', kind: 'quick-tool', tool: 'app_refresh_usage' },
    { id: 'act:doctor', label: 'Команда: Запустить диагностику среды (df doctor)', meta: 'Doctor', kind: 'quick-tool', tool: 'app_run_doctor' },
    { id: 'act:prs', label: 'Команда: Обновить открытые PR и Hosted CI', meta: 'GitHub', kind: 'quick-tool', tool: 'app_refresh_prs' },
    { id: 'act:pv-tab', label: 'Открыть вкладку Project Viewer V2 (ссылка и прогресс)', meta: 'Viewer V2', kind: 'open-viewer-tab' },
    { id: 'act:pv-restart', label: 'Project Viewer V2: Запустить / Перезапустить сервер', meta: 'Viewer V2', kind: 'viewer-restart' },
    { id: 'act:add-ai', label: 'Добавить новый ИИ / IDE провайдер...', meta: 'Modal', kind: 'open-add-provider' },
    { id: 'act:add-ext', label: 'Добавить новую команду-расширение Папки разработчика...', meta: 'Extension', kind: 'open-add-extension' },
  );

  const tickets = dashboard.summaries?.['queue-workbenches']?.tickets || [];
  for (const t of tickets) {
    items.push({
      id: `ticket:${t.id}`,
      label: `Тикет ${t.id}: ${t.title}`,
      meta: t.status,
      kind: 'open-ticket',
      ticketId: t.id,
    });
  }

  const exts = dashboard.summaries?.['extensions-system']?.extensions || [];
  for (const ext of exts) {
    items.push({
      id: `ext:${ext.id}`,
      label: `Расширение: ${ext.title}`,
      meta: ext.category,
      kind: 'jump-extension',
      extensionId: ext.id,
    });
  }

  return items;
}

export function renderCommandPaletteModal(state) {
  if (!state.cmdPaletteOpen) return '';
  const q = String(state.cmdQuery || '').trim().toLowerCase();
  const all = buildCommandPaletteItems(state.dashboard);
  const filtered = (q
    ? all.filter((it) => it.label.toLowerCase().includes(q) || String(it.meta || '').toLowerCase().includes(q))
    : all
  ).slice(0, 18);

  return `
    <div class="backdrop top" data-action="close-modal">
      <div class="cmdk-box" onclick="event.stopPropagation()">
        <input class="cmdk-input" id="cmdk-search-input" placeholder="Быстрый переход по разделам, тикетам, ИИ и командам..." value="${esc(state.cmdQuery || '')}" autofocus />
        <div class="cmdk-list">
          ${filtered.length > 0 ? filtered.map((it, idx) => `
            <button class="cmdk-item ${idx === 0 ? 'selected' : ''}" data-action="exec-cmdk"
              data-kind="${esc(it.kind)}" data-tab="${esc(it.tab || '')}" data-tool="${esc(it.tool || '')}"
              data-ticket="${esc(it.ticketId || '')}" data-ext="${esc(it.extensionId || '')}">
              <span>${esc(it.label)}</span>
              <span class="pill">${esc(it.meta || '')}</span>
            </button>`).join('') : '<div class="section-sub" style="padding:10px;">Ничего не найдено</div>'}
        </div>
      </div>
    </div>
  `;
}
