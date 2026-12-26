import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const DEFAULT_CLIENTS = [
  ['antigravity', 'Antigravity', 'json', '.gemini/antigravity/mcp_config.json', 1],
  ['codex', 'Codex CLI', 'toml', '.codex/config.toml', 1],
  ['claude-code', 'Claude Code', 'json', '.claude.json', 1],
  ['cursor', 'Cursor', 'json', '.cursor/mcp.json', 1],
  ['gemini-cli', 'Gemini CLI', 'json', '.gemini/settings.json', 1],
  ['kiro', 'Kiro IDE', 'json', '.kiro/settings/mcp.json', 1],
  ['xiaomi-mimo', 'Xiaomi MiMo', 'jsonc', '.config/mimocode/mimocode.jsonc', 1],
  ['deepseek-harness', 'DeepSeek Harness', 'yaml-snippet', '.dsh/profiles/headless/cordis.patch.yml', 0],
];

const STATUS_META = Object.freeze({
  already_configured: { cls: 'pill-ok', label: 'Подключён' },
  installed: { cls: 'pill-ok', label: 'Установлен' },
  updated: { cls: 'pill-ok', label: 'Обновлён' },
  would_install: { cls: 'pill-warn', label: 'К установке' },
  would_update: { cls: 'pill-warn', label: 'К обновлению' },
  skipped_not_installed: { cls: '', label: 'Не установлен' },
  snippet_only: { cls: 'pill-info', label: 'Только сниппет' },
  parse_error: { cls: 'pill-danger', label: 'Ошибка конфига' },
  blocked: { cls: 'pill-danger', label: 'Заблокирован' },
  unverified: { cls: '', label: 'Не проверено' },
});

export function renderMcpInstallerPanel(state = {}) {
  const report = state?.mcpInstaller?.report || null;
  const busy = Boolean(state?.mcpInstaller?.busy);
  const errText = state?.mcpInstaller?.error || '';
  const clients = Array.isArray(report?.clients) && report.clients.length
    ? report.clients
    : DEFAULT_CLIENTS.map(([id, label, format, rel, auto]) => ({
      id,
      label,
      format,
      configPath: `~/${rel}`,
      supportsAutoWrite: Boolean(auto),
      status: 'unverified',
    }));
  const sum = report?.summary || null;

  const rowsHtml = clients.map((c) => {
    const meta = STATUS_META[c.status] || { cls: '', label: 'Не проверен' };
    const detail = c.error ? c.error : (Array.isArray(c.changedKeys) && c.changedKeys.length ? `изменятся: ${c.changedKeys.join(', ')}` : '');
    return `<div class="df-repo-row"><div><strong>${esc(c.label || c.id)}</strong> <span class="section-sub mono">${esc(c.format || '')}</span><div class="section-sub mono">${esc(c.configPath || '')}</div>${detail ? `<div class="section-sub">${esc(detail)}</div>` : ''}</div><span class="pill ${meta.cls}">${esc(meta.label)}</span></div>`;
  }).join('');

  const summaryHtml = sum
    ? `<span class="section-sub mono">ok:${esc(sum.alreadyConfigured ?? (sum.installed + sum.updated) ?? 0)} · plan:${esc(sum.needsAction ?? 0)} · err:${esc(sum.blockedOrError ?? sum.failed ?? 0)}</span>`
    : '<span class="section-sub">Нажмите «Проверить клиенты», чтобы выполнить безопасный Dry-Run.</span>';

  return `<div class="panel" data-mcp-installer="panel">
    <div class="panel-head">
      <div class="panel-title df-inline-ico">${dfIcon('terminal', { size: 14 })} Автоподключение DF MCP во все IDE и CLI</div>
      <div class="df-row-gap df-wrap">
        ${summaryHtml}
        <button type="button" class="btn btn-sm" data-action="mcp-install-inspect" ${busy ? 'disabled' : ''}>${dfIcon('search', { size: 12 })} Проверить клиенты (Dry-Run)</button>
        <button type="button" class="btn btn-sm btn-primary" data-action="mcp-install-apply" ${busy ? 'disabled' : ''}>${dfIcon('check-circle', { size: 12 })} Подключить DF MCP во все IDE/CLI</button>
      </div>
    </div>
    <div class="panel-body df-stack-sm">
      <div class="section-sub">Идемпотентно добавляет <code>df-control-center</code> и <code>df-studio</code> без дубликатов (с резервной копией <code>.df-bak</code>, сохранением чужих серверов и защитой от symlink/junction).</div>
      ${errText ? `<div class="section-sub df-text-danger">${esc(errText)}</div>` : ''}
      <div>${rowsHtml}</div>
    </div>
  </div>`;
}

export async function handleMcpInstallerAction(action, _btn, deps = {}) {
  const { state, transport, render, addToast } = deps;
  state.mcpInstaller = state.mcpInstaller || {};

  if (action === 'mcp-install-inspect') {
    state.mcpInstaller.busy = true;
    render?.();
    try {
      const res = await transport.callTool('app_fleet_mcp_installer', { action: 'inspect' });
      const sc = res?.structuredContent || res;
      const failed = sc?.ok === false || Boolean(res?.isError);
      const errMsg = sc?.error || sc?.reason || 'неизвестная ошибка';
      if (!failed) state.mcpInstaller.report = sc;
      state.mcpInstaller.error = failed ? `Ошибка проверки MCP клиентов: ${errMsg}` : '';
      addToast?.(
        failed ? `Ошибка проверки MCP клиентов: ${errMsg}` : `Проверка MCP клиентов завершена (нужно обновить: ${sc?.summary?.needsAction ?? 0})`,
        failed ? 'err' : 'ok',
      );
    } catch (err) {
      state.mcpInstaller.error = `Ошибка проверки MCP клиентов: ${err?.message || err}`;
      addToast?.(state.mcpInstaller.error, 'err');
    } finally {
      state.mcpInstaller.busy = false;
      render?.();
    }
    return true;
  }

  if (action === 'mcp-install-apply') {
    state.confirmModal = {
      title: 'Подключить DF MCP во все установленные IDE и CLI?',
      message: 'Будут безопасно обновлены только установленные клиенты (с резервной копией .df-bak). Чужие MCP-серверы сохраняются.',
      onConfirm: async () => {
        state.mcpInstaller.busy = true;
        state.mcpInstaller.error = '';
        render?.();
        try {
          const res = await transport.callTool('app_fleet_mcp_installer', { action: 'apply', confirmAction: true });
          const sc = res?.structuredContent || res;
          if (sc?.ok) {
            state.mcpInstaller.report = sc;
            state.mcpInstaller.error = '';
          } else {
            state.mcpInstaller.report = sc || state.mcpInstaller.report;
            state.mcpInstaller.error = `Автоподключение MCP завершилось с ошибками: ${sc?.error || sc?.summary?.failed || 'unknown'}`;
          }
          addToast?.(
            sc?.ok
              ? `DF MCP подключён (нов.: ${sc.summary?.installed || 0}, обн.: ${sc.summary?.updated || 0})`
              : `Завершено с ошибками: ${sc?.summary?.failed || 0}`,
            sc?.ok ? 'ok' : 'err',
          );
        } catch (err) {
          state.mcpInstaller.error = `Ошибка автоподключения MCP: ${err?.message || err}`;
          addToast?.(state.mcpInstaller.error, 'err');
        } finally {
          state.mcpInstaller.busy = false;
          render?.();
        }
      },
    };
    render?.();
    return true;
  }

  return false;
}
