import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

export function renderMimoGatewayPanel(state = {}) {
  const gw = state?.mimoGateway || {};
  const busy = Boolean(gw.busy);
  const contacts = Array.isArray(gw.contacts) ? gw.contacts : [];
  const lastRes = gw.lastResult || null;

  const contactsHtml = contacts.length
    ? `<div class="df-row-gap df-wrap">${contacts.slice(0, 8).map((c) => `<span class="pill">${esc(c.name || c.label || c.id || String(c))}</span>`).join('')}</div>`
    : '<span class="section-sub">Нажмите «Контакты», чтобы проверить запущенный Xiaomi MiMo AI Desktop gateway.</span>';

  const resultHtml = lastRes
    ? `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon(lastRes.ok ? 'check-circle' : 'alert-triangle', { size: 12 })} ${lastRes.ok ? 'Ответ шлюза' : 'Шлюз недоступен'}</strong>${lastRes.requestId ? `<span class="pill mono">${esc(lastRes.requestId)}</span>` : ''}</div><div class="section-sub mono">${esc(String(lastRes.summary || lastRes.reply || lastRes.error || JSON.stringify(lastRes)).slice(0, 400))}</div></div>`
    : '';

  return `<div class="panel" data-mimo-gateway="panel">
    <div class="panel-head">
      <div class="panel-title df-inline-ico">${dfIcon('message', { size: 14 })} Xiaomi MiMo Desktop Gateway</div>
      <div class="df-row-gap df-wrap">
        <button type="button" class="btn btn-sm" data-action="mimo-gw-contacts" ${busy ? 'disabled' : ''}>${dfIcon('user', { size: 12 })} Контакты</button>
        <button type="button" class="btn btn-sm" data-action="mimo-gw-reply" ${busy ? 'disabled' : ''}>${dfIcon('refresh', { size: 12 })} Проверить ответ</button>
        <button type="button" class="btn btn-sm" data-action="mimo-gw-report" ${busy ? 'disabled' : ''}>${dfIcon('sparkles', { size: 12 })} Событие</button>
      </div>
    </div>
    <div class="panel-body df-stack-sm">
      ${contactsHtml}
      <div class="df-row-gap df-wrap">
        <label class="sr-only" for="mimo-gw-contact">Контакт Xiaomi MiMo</label>
        <input class="input" id="mimo-gw-contact" value="${esc(gw.contact || '')}" placeholder="Контакт / сессия" />
        <label class="sr-only" for="mimo-gw-message">Сообщение</label>
        <input class="input df-flex-input" id="mimo-gw-message" value="${esc(gw.message || '')}" placeholder="Сообщение в desktop-сессию Xiaomi MiMo..." />
        <label class="sr-only" for="mimo-gw-req-id">Request ID</label>
        <input class="input mono" id="mimo-gw-req-id" value="${esc(gw.requestId || '')}" placeholder="requestId" />
        <button type="button" class="btn btn-sm btn-primary" data-action="mimo-gw-talk" ${busy ? 'disabled' : ''}>${dfIcon('arrow-right', { size: 12 })} Отправить</button>
      </div>
      ${resultHtml}
    </div>
  </div>`;
}

export async function handleMimoGatewayAction(action, _btn, deps = {}) {
  const { state, transport, render, addToast } = deps;
  state.mimoGateway = state.mimoGateway || {};
  const gw = state.mimoGateway;
  if (typeof document !== 'undefined') {
    const c = document.getElementById('mimo-gw-contact'); if (c) gw.contact = c.value;
    const m = document.getElementById('mimo-gw-message'); if (m) gw.message = m.value;
    const r = document.getElementById('mimo-gw-req-id'); if (r) gw.requestId = r.value;
  }
  if (gw.busy) return true;
  gw.busy = true;
  render?.();
  try {
    let payload = null;
    if (action === 'mimo-gw-contacts') {
      payload = { action: 'contacts' };
    } else if (action === 'mimo-gw-talk') {
      if (!String(gw.message || '').trim()) { addToast?.('Введите сообщение для Xiaomi MiMo', 'err'); return true; }
      payload = { action: 'talk', contact: String(gw.contact || '').trim() || undefined, message: String(gw.message || '').trim(), mode: 'async' };
    } else if (action === 'mimo-gw-reply') {
      if (!String(gw.requestId || '').trim()) { addToast?.('Укажите requestId', 'err'); return true; }
      payload = { action: 'reply', requestId: String(gw.requestId || '').trim() };
    } else if (action === 'mimo-gw-report') {
      payload = { action: 'report_event', type: 'df.control_center.ping', subject: 'DF Control Center', summary: String(gw.message || 'Проверка связи со шлюзом').trim() };
    } else {
      return false;
    }
    const res = await transport.callTool('app_mimo_desktop_gateway', payload);
    const sc = res?.structuredContent || res;
    gw.lastResult = sc;
    if (action === 'mimo-gw-contacts' && Array.isArray(sc?.contacts)) gw.contacts = sc.contacts;
    if (sc?.requestId) gw.requestId = String(sc.requestId);
    addToast?.(sc?.ok ? `MiMo Gateway (${payload.action}): OK` : (sc?.error || 'Шлюз MiMo недоступен'), sc?.ok ? 'ok' : 'err');
  } catch (err) {
    gw.lastResult = { ok: false, error: err?.message || String(err) };
    addToast?.(`Ошибка MiMo Gateway: ${err?.message || err}`, 'err');
  } finally {
    gw.busy = false;
    render?.();
  }
  return true;
}
