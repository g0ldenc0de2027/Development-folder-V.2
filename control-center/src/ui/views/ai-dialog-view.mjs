import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { registerView } from './registry.mjs';

const MODES = ['single', 'council_blind', 'council_debate', 'audit_duplicate', 'audit_sharded', 'code_tournament', 'lead_worker_wave'];
const INTENTS = ['question', 'spec_intake', 'task_dispatch', 'review', 'approval', 'research', 'audit', 'incident'];
const STARTERS = [
  ['file-code', 'ТЗ', 'Сформируй ТЗ по проекту.'],
  ['search', 'Аудит', 'Аудит архитектуры: топ-5 улучшений.'],
  ['shield-check', 'Тесты', 'Edge-case тесты для правок.'],
  ['wand', 'Дизайн-аудит', 'Запусти DF Design Studio аудит UI.'],
];

function providerChoices(d = {}) {
  const fl = d?.summaries?.['fleet-models'] || {};
  const byProv = d?.summaries?.['usage-economics']?.multiAccountPool?.byProvider || {};
  const list = [...(fl.primary || []), ...(fl.extended || [])].filter((p) => p?.config?.enabled)
    .map((p) => {
      const pid = String(p.providerId || p.id || '');
      const displayName = String(p.displayName || pid);
      const accountName = String(byProv[pid]?.accountName || p.accountName || '').trim();
      const activeModel = String(p.config?.model || p.defaultModel || '').trim();
      const models = [];
      const seen = new Set();
      for (const m of p.models || []) {
        const id = String(m?.id || '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({ id, label: String(m?.label || id) });
      }
      if (activeModel && !seen.has(activeModel)) models.unshift({ id: activeModel, label: activeModel });
      if (!models.length) models.push({ id: 'default', label: 'default' });
      return { providerId: pid, displayName, accountName, activeModel: activeModel || models[0].id, models };
    });
  if (list.length) return list;
  return [
    { providerId: 'antigravity', displayName: 'Antigravity · Lead', accountName: '', activeModel: 'default', models: [{ id: 'default', label: 'Lead Default' }] },
    { providerId: 'deepseek-harness', displayName: 'DeepSeek Harness', accountName: '', activeModel: 'deepseek-flash', models: [{ id: 'deepseek-flash', label: 'DeepSeek-V4.1-Flash' }] },
    { providerId: 'zcode', displayName: 'ZCode / GLM', accountName: '', activeModel: 'GLM-5.3-Flash', models: [{ id: 'GLM-5.3-Flash', label: 'GLM-5.3-Flash' }] },
    { providerId: 'kimi', displayName: 'Kimi CLI', accountName: '', activeModel: 'kimi-code/k3.2-flash', models: [{ id: 'kimi-code/k3.2-flash', label: 'K3.2 Flash' }] },
    { providerId: 'qoder', displayName: 'Qoder AI', accountName: '', activeModel: 'MiniMax-M4', models: [{ id: 'MiniMax-M4', label: 'MiniMax-M4' }] },
    { providerId: 'workbuddy-ai', displayName: 'WorkBuddy AI', accountName: '', activeModel: 'hy4.1-flash', models: [{ id: 'hy4.1-flash', label: 'Hy4.1 flash (Free)' }] },
  ];
}

const fmtT = (iso) => { const ts = Date.parse(iso || ''); return Number.isFinite(ts) ? new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : ''; };

export function renderAiDialogPanel(d = {}, state = {}, { compact = false } = {}) {
  const sum = d?.summaries?.['ai-dialog'] || {}, all = Array.isArray(sum.threads) ? sum.threads : [];
  const ws = d?.summaries?.['workspace-picker'] || {}, pName = ws.activeProject?.name || 'Development folder V.2', pKey = String(ws.activeWorkspacePath || '').trim().toLowerCase();
  const dsPrefs = d?.summaries?.['design-system']?.preferences || {};
  const dsLabel = `${state.dsPreviewTheme || dsPrefs.theme || 'auto'}/${state.dsPreviewAccent || dsPrefs.accentId || 'blue'}`;
  const scoped = Boolean(state?.aiDialog?.projectOnly && pKey);
  const threads = scoped ? all.filter((t) => !t.projectPath || String(t.projectPath).trim().toLowerCase() === pKey) : all;
  const active = threads.find((t) => t.thread_id === state?.aiDialog?.activeThreadId) || threads[0] || null;
  const msgs = Array.isArray(active?.messages) ? active.messages : [];
  const kbOk = d?.summaries?.['knowledge-base']?.sharedKb?.vaultStatus === 'connected';
  const modes = Array.isArray(sum.dispatchModes) && sum.dispatchModes.length ? sum.dispatchModes : MODES;
  const intents = Array.isArray(sum.intents) && sum.intents.length ? sum.intents : INTENTS;
  const providers = providerChoices(d);
  const selProv = providers.find((p) => p.providerId === state?.aiDialog?.providerId) || providers[0];
  const selModel = selProv.models.some((m) => m.id === state?.aiDialog?.modelId) ? state.aiDialog.modelId : selProv.activeModel;
  const selMode = state?.aiDialog?.dispatchMode || 'single', selIntent = state?.aiDialog?.intent || 'task_dispatch';
  const draft = state?.aiDialog?.draft || '', sending = Boolean(state?.aiDialog?.sending), probing = Boolean(state?.probingFleet);
  const tHtml = threads.length ? threads.map((t) => {
    const act = active && t.thread_id === active.thread_id;
    return `<div class="df-thread-row ${act ? 'is-active' : ''}"><button type="button" class="df-thread-item ${act ? 'is-active' : ''}" data-action="aidlg-select-thread" data-thread-id="${esc(t.thread_id)}"><div class="df-thread-title">${esc(t.title || 'Диалог')}</div><div class="section-sub">${esc((t.messages || []).length)} сообщ.</div></button><button type="button" class="btn btn-sm df-thread-del" data-action="aidlg-delete-thread" data-thread-id="${esc(t.thread_id)}" data-thread-title="${esc(t.title || 'Диалог')}" aria-label="Удалить">${dfIcon('trash', { size: 12 })}</button></div>`;
  }).join('') : '<div class="section-sub">Начните первый диалог.</div>';
  const mHtml = msgs.length ? msgs.map((m) => `<article class="df-msg ${m.role === 'user' ? 'is-user' : 'is-ai'}"><div class="df-msg-meta"><strong>${esc(m.author || (m.role === 'user' ? 'Владелец' : 'ИИ'))}</strong>${m.model_id ? `<span class="pill mono">${esc(m.model_id)}</span>` : ''}${m.created_at_utc ? `<span class="section-sub mono">${esc(fmtT(m.created_at_utc))}</span>` : ''}${m.dispatch_mode ? `<span class="pill mono">${esc(m.dispatch_mode)}</span>` : ''}${m.kb_context?.shared_status === 'AVAILABLE' ? `<span class="pill pill-ok">БЗ${m.kb_context?.recalled_refs?.length ? `:${esc(m.kb_context.recalled_refs.length)}` : ''}</span>` : (m.kb_context?.recalled_refs?.length ? `<span class="pill">БЗ:${esc(m.kb_context.recalled_refs.length)}</span>` : '')}${m.verified_by_df ? '<span class="pill pill-ok">verified_by_df</span>' : (m.execution_mode === 'live_cli' ? '<span class="pill pill-ok">live</span>' : (m.execution_mode === 'live_error' ? '<span class="pill pill-danger">ошибка</span>' : (m.draft_only ? '<span class="pill pill-warn">черновик</span>' : '')))}${m.body_sha256 ? `<span class="pill mono">SHA ${esc(String(m.body_sha256).slice(0, 8))}</span>` : ''}</div><div class="df-msg-body">${esc(m.summary_for_operator || '')}</div>${m.role === 'ai' ? `<div class="df-row-gap df-wrap">${m.operator_decision?.decision ? `<span class="pill pill-ok df-inline-ico">${dfIcon('check', { size: 12 })} ${esc(m.operator_decision.decision)}</span>` : `<button type="button" class="btn btn-sm btn-ok" data-action="aidlg-decide" data-thread-id="${esc(m.thread_id)}" data-msg-id="${esc(m.msg_id)}" data-decision="approved">${dfIcon('check', { size: 12 })} Утвердить</button><button type="button" class="btn btn-sm btn-primary" data-action="aidlg-to-ticket" data-thread-id="${esc(m.thread_id)}" data-msg-id="${esc(m.msg_id)}">${dfIcon('play', { size: 12 })} В работу</button><button type="button" class="btn btn-sm" data-action="aidlg-refine" data-thread-id="${esc(m.thread_id)}" data-msg-id="${esc(m.msg_id)}">${dfIcon('edit', { size: 12 })} Уточнить</button>`}</div>` : ''}</article>`).join('')
    : `<div class="sub-box"><div class="section-sub">Задача в контексте проекта и БЗ.</div><div class="df-starter-chips">${STARTERS.map(([ic, l, p]) => `<button type="button" class="btn btn-sm" data-action="aidlg-starter" data-prompt="${esc(p)}">${dfIcon(ic, { size: 12 })} ${esc(l)}</button>`).join('')}</div></div>`;
  const sels = `<label class="section-sub" for="aidlg-provider">ИИ:</label><select id="aidlg-provider" class="select df-select-auto" aria-label="Провайдер ИИ">${providers.map((p) => `<option value="${esc(p.providerId)}" ${p.providerId === selProv.providerId ? 'selected' : ''}>${esc(p.displayName)}${p.accountName ? ` (${esc(p.accountName)})` : ''}${p.activeModel ? ` · ${esc(p.activeModel)}` : ''}</option>`).join('')}</select><label class="section-sub" for="aidlg-model">Модель:</label><select id="aidlg-model" class="select df-select-auto" aria-label="Модель ИИ">${selProv.models.map((m) => `<option value="${esc(m.id)}" ${m.id === selModel ? 'selected' : ''}>${esc(m.label || m.id)}</option>`).join('')}</select><button type="button" class="btn btn-sm" data-action="probe-fleet" ${probing ? 'disabled' : ''} title="Обновить список моделей" aria-label="Обновить список моделей">${dfIcon('refresh', { size: 12, className: probing ? 'df-spin' : '' })}</button>${!compact ? `<select id="aidlg-mode" class="select df-select-auto" aria-label="Режим">${modes.map((m) => `<option value="${esc(m)}" ${selMode === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select><select id="aidlg-intent" class="select df-select-auto" aria-label="Интент">${intents.map((it) => `<option value="${esc(it)}" ${selIntent === it ? 'selected' : ''}>${esc(it)}</option>`).join('')}</select>` : ''}`;
  return `<section class="df-dialog-shell${compact ? ' is-compact' : ''}" data-ai-dialog="workspace" aria-label="Чат с ИИ"><aside class="df-dialog-threads" aria-label="Треды"><button type="button" class="btn btn-sm btn-primary df-full-w" data-action="aidlg-new-thread">${dfIcon('plus', { size: 12 })} Новый диалог</button><div class="df-between"><span class="section-sub">Диалоги (${threads.length})</span>${pKey ? `<button type="button" class="btn btn-sm" data-action="aidlg-toggle-scope">${scoped ? 'Проект' : 'Все'}</button>` : ''}</div><div class="df-thread-list">${tHtml}</div></aside><div class="df-dialog-main"><div class="df-dialog-ctx"><div class="df-row-gap df-wrap"><button type="button" class="pill pill-info df-inline-ico" data-action="open-workspace-modal">${dfIcon('folder', { size: 12 })} ${esc(pName)}</button><button type="button" class="pill ${kbOk ? 'pill-ok' : 'pill-warn'} df-inline-ico" data-action="shared-kb-open-gate">${dfIcon('database', { size: 12 })} ${kbOk ? 'БЗ ON' : 'БЗ OFF'}</button><button type="button" class="pill df-inline-ico" data-action="open-ds-quick">${dfIcon('sliders', { size: 12 })} DS: ${esc(dsLabel)}</button><button type="button" class="pill df-inline-ico" data-action="open-skills-rules">${dfIcon('file-code', { size: 12 })} SKILLS</button></div><div class="df-row-gap df-wrap">${sels}</div></div><div class="df-dialog-messages" id="aidlg-messages">${mHtml}</div><div class="df-dialog-composer"><textarea id="aidlg-input" class="input" rows="3" placeholder="Напишите задачу или вопрос ИИ..." ${sending ? 'disabled' : ''}>${esc(draft)}</textarea><div class="df-between df-wrap"><span class="section-sub"><code>dialog.v1</code> · Enter — отправить</span><button type="button" class="btn btn-sm btn-primary" data-action="aidlg-send" ${sending ? 'disabled' : ''}>${sending ? 'Отправка…' : 'Отправить'}</button></div></div></div></section>`;
}

registerView({ id: 'ai-dialog', render(state) { return renderAiDialogPanel(state.dashboard || {}, state, { compact: false }); } });

export async function handleAiDialogAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  state.aiDialog = state.aiDialog || { activeThreadId: '', draft: '', dispatchMode: 'single', intent: 'task_dispatch', providerId: '', modelId: '', author: '', projectOnly: false, sending: false, scrollToBottom: false };
  const ws = state.dashboard?.summaries?.['workspace-picker'] || {}, projectPath = ws.activeWorkspacePath || '', projectName = ws.activeProject?.name || '';
  if (action === 'aidlg-toggle-scope') { state.aiDialog.projectOnly = !state.aiDialog.projectOnly; render?.(); return true; }
  if (action === 'aidlg-starter') { state.aiDialog.draft = String(btn.dataset.prompt || ''); render?.(); document.getElementById('aidlg-input')?.focus(); return true; }
  if (action === 'aidlg-select-thread') { state.aiDialog.activeThreadId = String(btn.dataset.threadId || ''); state.aiDialog.scrollToBottom = true; render?.(); return true; }
  if (action === 'aidlg-new-thread') {
    const res = await transport.callTool('app_ai_dialog_action', { action: 'create_thread', title: 'Новый диалог', projectPath, projectName });
    if (res?.thread?.thread_id) state.aiDialog.activeThreadId = res.thread.thread_id;
    state.aiDialog.scrollToBottom = true; await refreshDashboard?.(true); addToast?.('Создан диалог'); return true;
  }
  if (action === 'aidlg-delete-thread') {
    const threadId = String(btn.dataset.threadId || ''), title = String(btn.dataset.threadTitle || 'диалог');
    if (!threadId) return true;
    state.confirmModal = {
      title: `Удалить «${title}»?`, message: 'История будет удалена.',
      onConfirm: async () => {
        await transport.callTool('app_ai_dialog_action', { action: 'delete_thread', threadId, confirmAction: true });
        if (state.aiDialog.activeThreadId === threadId) state.aiDialog.activeThreadId = '';
        await refreshDashboard?.(true); addToast?.('Диалог удалён');
      },
    };
    render?.(); return true;
  }
  if (action === 'aidlg-send') {
    if (state.aiDialog.sending) return true;
    const text = String(document.getElementById('aidlg-input')?.value ?? state.aiDialog.draft ?? '').trim();
    if (!text) return true;
    const providers = providerChoices(state.dashboard);
    const pid = document.getElementById('aidlg-provider')?.value || state.aiDialog.providerId || providers[0].providerId;
    const provObj = providers.find((p) => p.providerId === pid) || providers[0];
    const modelId = document.getElementById('aidlg-model')?.value || state.aiDialog.modelId || provObj.activeModel;
    state.aiDialog.providerId = provObj.providerId;
    state.aiDialog.modelId = modelId;
    state.aiDialog.author = `${provObj.displayName}${provObj.accountName ? ` (${provObj.accountName})` : ''} · ${modelId}`;
    state.aiDialog.dispatchMode = document.getElementById('aidlg-mode')?.value || state.aiDialog.dispatchMode || 'single';
    state.aiDialog.intent = document.getElementById('aidlg-intent')?.value || state.aiDialog.intent || 'task_dispatch';
    state.aiDialog.sending = true; render?.();
    try {
      const ths = state.dashboard?.summaries?.['ai-dialog']?.threads || [];
      const threadId = ths.some((t) => t.thread_id === state.aiDialog.activeThreadId) ? state.aiDialog.activeThreadId : undefined;
      const res = await transport.callTool('app_ai_dialog_action', { action: 'send_message', threadId, text, author: state.aiDialog.author, providerId: provObj.providerId, modelId, dispatchMode: state.aiDialog.dispatchMode, intent: state.aiDialog.intent, projectPath, projectName });
      const sc = res?.structuredContent || res;
      if (sc?.thread?.thread_id) state.aiDialog.activeThreadId = sc.thread.thread_id;
      state.aiDialog.scrollToBottom = true;
      if (sc?.ok === false || res?.isError) addToast?.(sc?.guidance || sc?.code || 'Ошибка ИИ', 'err');
      else state.aiDialog.draft = '';
      await refreshDashboard?.(true);
    } finally { state.aiDialog.sending = false; render?.(); }
    return true;
  }
  if (action === 'aidlg-decide') {
    await transport.callTool('app_ai_dialog_action', { action: 'apply_action', threadId: btn.dataset.threadId || '', msgId: btn.dataset.msgId || '', decision: btn.dataset.decision || 'approved' });
    await refreshDashboard?.(true); addToast?.('Решение зафиксировано'); return true;
  }
  if (action === 'aidlg-to-ticket') {
    const th = (state.dashboard?.summaries?.['ai-dialog']?.threads || []).find((t) => t.thread_id === btn.dataset.threadId);
    const msg = (th?.messages || []).find((m) => m.msg_id === btn.dataset.msgId);
    state.createAiTicketModal = { title: msg?.source_prompt?.slice(0, 80) || th?.title || 'Задача из чата с ИИ', packet: msg?.summary_for_operator || '', count: 0 };
    render?.(); return true;
  }
  if (action === 'aidlg-refine') { state.aiDialog.draft = 'Уточни: '; render?.(); document.getElementById('aidlg-input')?.focus(); return true; }
  return false;
}
