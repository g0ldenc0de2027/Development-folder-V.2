import { esc } from './components.mjs';

export function buildCommandPaletteItems(dashboard) {
  if (!dashboard) return [];
  const items = [];

  const groupTitleById = new Map((dashboard.groups || []).map((g) => [g.id, g.shortTitle || g.title]));
  for (const mod of dashboard.modules || []) {
    const grpLabel = groupTitleById.get(mod.group) || mod.group || 'Раздел';
    items.push({
      id: `tab:${mod.id}`,
      label: `Перейти: ${mod.title}`,
      meta: `${grpLabel} → ${mod.shortTitle || mod.id}`,
      kind: 'switch-tab',
      tab: mod.id,
    });
  }

  items.push({ id: 'act:prs', label: 'Обновить открытые PR и Hosted CI', meta: 'Конвейер', kind: 'refresh-prs' });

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
      <div class="cmdk-box" role="dialog" aria-modal="true" aria-label="Командная палитра" onclick="event.stopPropagation()">
        <input class="cmdk-input" id="cmdk-search-input" aria-label="Поиск команд" placeholder="Быстрый переход по разделам, тикетам, ИИ и командам..." value="${esc(state.cmdQuery || '')}" autofocus />
        <div class="cmdk-list">
          ${filtered.length > 0 ? filtered.map((it, idx) => `
            <button class="cmdk-item ${idx === 0 ? 'selected' : ''}" data-action="exec-cmdk"
              data-kind="${esc(it.kind)}" data-tab="${esc(it.tab || '')}"
              data-ticket="${esc(it.ticketId || '')}" data-ext="${esc(it.extensionId || '')}">
              <span>${esc(it.label)}</span>
              <span class="pill">${esc(it.meta || '')}</span>
            </button>`).join('') : '<div class="section-sub" style="padding:10px;">Ничего не найдено</div>'}
        </div>
      </div>
    </div>
  `;
}
