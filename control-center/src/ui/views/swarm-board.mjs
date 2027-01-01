import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

export function buildSwarmSlots(fleetSummary = {}) {
  const allProviders = [
    ...(fleetSummary.primary || []),
    ...(fleetSummary.extended || []),
  ];
  const greenProviders = allProviders.filter((p) => p?.config?.enabled && p?.health?.light === 'GREEN');
  const allocated = [];
  for (const provider of greenProviders) {
    const conc = Math.max(1, Math.min(8, Number(provider.config?.maxConcurrent || 1)));
    for (let k = 0; k < conc; k++) {
      allocated.push({
        active: true,
        providerId: provider.providerId,
        displayName: provider.displayName || provider.providerId,
        model: provider?.config?.model || 'default',
        leadWriteCapable: Boolean(provider?.config?.leadWriteCapable),
      });
    }
  }
  const slotCount = Math.max(20, Math.min(24, allocated.length));
  const slots = [];
  for (let i = 0; i < slotCount; i++) {
    const entry = allocated[i] || null;
    slots.push({
      slotIndex: i + 1,
      active: Boolean(entry),
      providerId: entry ? entry.providerId : null,
      displayName: entry ? entry.displayName : 'Свободный резервный слот',
      model: entry ? entry.model : 'idle',
      leadWriteCapable: Boolean(entry?.leadWriteCapable),
    });
  }
  return { greenProviders, readySlotCount: allocated.length, slots };
}

export function renderSwarmBoardPanel(fleet = {}) {
  const { greenProviders, readySlotCount, slots } = buildSwarmSlots(fleet);
  const leadCapable = greenProviders.filter((p) => p?.config?.leadWriteCapable);
  return `
    <div class="panel" id="t282-swarm-board">
      <div class="panel-head">
        <div class="panel-title">Live Swarm Board (1..20+ параллельных слотов &amp; Lead Write-Capable)</div>
        <div class="inline-actions">
          <span class="pill pill-ok">${dfIcon('check-circle')} Активных ИИ: ${greenProviders.length} · Слотов готово: ${readySlotCount}</span>
          <span class="pill pill-info">Lead Write-Capable: ${leadCapable.length}</span>
          <button class="btn btn-sm" data-action="jump-next-blocker" title="Ctrl+J">${dfIcon('arrow-right')} Блокеры (Ctrl+J)</button>
        </div>
      </div>
      <div class="panel-body">
        <div class="section-sub u-mb-2">
          Готовые слоты строго соответствуют <code>maxConcurrent</code> включённых GREEN провайдеров; резервные слоты остаются <code>IDLE</code>. Красные и выключенные ИИ не назначаются.
        </div>
        <div class="u-grid-swarm">
          ${slots.map((s) => `
            <div class="sub-box u-p-2${s.active ? '' : ' u-dim'}">
              <div class="u-row u-between">
                <strong class="mono">#${s.slotIndex}</strong>
                <span class="pill ${s.active ? 'pill-ok' : ''}">${s.active ? `${dfIcon('check-circle')} READY` : 'IDLE'}</span>
              </div>
              <div class="u-fs-sm u-mt-1"><strong>${esc(s.displayName)}</strong></div>
              <div class="section-sub mono">${esc(s.model)}${s.leadWriteCapable ? ' · LEAD' : ''}</div>
            </div>`).join('')}
        </div>
      </div>
    </div>
  `;
}
