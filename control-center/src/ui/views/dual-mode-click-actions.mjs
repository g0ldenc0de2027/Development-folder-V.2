import { computeHbmsDigest, evaluatePrApproveGate } from '../../modules/fleet-cockpit.mjs';
import { handleAiDialogAction } from './ai-dialog-view.mjs';
import { handleCreateProjectAction, snapshotCreateForm } from './create-project-view.mjs';
import { handleSpecStudioAction } from './spec-studio-view.mjs';
import { handleMcpInstallerAction } from './mcp-installer-panel.mjs';
import { handleMimoGatewayAction } from './mimo-gateway-panel.mjs';
import { handleDfStudioMcpAction } from './df-studio-mcp-panel.mjs';
import { handleBackupFolderAction } from './backup-folder-modal.mjs';
import { handleCodeGraphAction } from './code-graph-panel.mjs';
import { handleCommercialIdeaAction } from './commercial-ideas-panel.mjs';
import { handleImprovementJournalAction } from './improvement-journal-view.mjs';
import { handleFleetLimitAlertsAction } from './fleet-limit-alerts.mjs';
import { handleWorkspacePickerAction } from './workspace-picker-modal.mjs';

const FLEET_LIMIT_ACTIONS = new Set([
  'open-quota-modal',
  'open-fleet-limits',
  'save-limit-thresholds',
  'quick-switch-account',
  'quick-toggle-provider',
  'apply-provider-model',
  'save-provider-meta',
]);

let dualModeListenersBound = false;
export function bindDualModeFormListeners({ state, transport, refreshDashboard, render, addToast }) {
  if (dualModeListenersBound || typeof document === 'undefined') return;
  dualModeListenersBound = true;
  document.addEventListener('change', async (ev) => {
    const el = ev.target;
    if (!el) return;
    if (el.dataset?.changeAction === 'quick-select-model') {
      const agentId = String(el.dataset.providerId || '').trim();
      const model = String(el.value || '').trim();
      if (!agentId || !model) return;
      try {
        await transport.callTool('app_update_agent_config', { agentId, model });
        await refreshDashboard?.(true);
        addToast?.(`${agentId}: модель → ${model}`);
      } catch (err) {
        addToast?.(`Ошибка смены модели: ${err?.message || err}`, 'err');
      }
      return;
    }
    if (!el.id) return;
    if (el.id === 'ws-tier') state.wsTier = el.value;
    else if (el.id === 'ws-risk') state.wsRisk = el.value;
    else if (el.id === 'ws-nda') state.wsNda = el.value;
    else if (el.id === 'ws-design-archetype') state.wsDesignArchetype = el.value;
    else if (el.id === 'cp-tier') { state.cp = state.cp || {}; state.cp.tier = el.value; }
    else if (el.id === 'cp-risk') { state.cp = state.cp || {}; state.cp.riskProfile = el.value; }
    else if (el.id === 'cp-nda') { snapshotCreateForm(state); state.cp.ndaLevel = el.value; render?.(); }
    else if (el.id === 'cp-design-archetype') { state.cp = state.cp || {}; state.cp.designArchetype = el.value; }
    else if (el.id === 'cp-display-title') { state.cp = state.cp || {}; state.cp.displayTitle = el.value; }
    else if (el.id === 'cp-product-type') { snapshotCreateForm(state); state.cp.productType = el.value; render?.(); }
    else if (el.id === 'cp-wizard-mode') { snapshotCreateForm(state); state.cp.wizardMode = el.value; render?.(); }
    else if (el.id === 'cp-identity-mode') { state.cp = state.cp || {}; state.cp.identityMode = el.value; }
    else if (el.id === 'cp-lead-provider') {
      state.cp = state.cp || {};
      state.cp.leadProviderId = el.value;
      const fl = state.dashboard?.summaries?.['fleet-models'] || {};
      const fe = [...(fl.primary || []), ...(fl.extended || [])].find((p) => (p.providerId || p.id) === el.value);
      state.cp.leadModelId = fe?.config?.model || fe?.defaultModel || fe?.models?.[0]?.id || '';
      render?.();
    } else if (el.id === 'cp-lead-model') { state.cp = state.cp || {}; state.cp.leadModelId = el.value; }
    else if (el.id === 'aidlg-provider') {
      state.aiDialog = state.aiDialog || {};
      state.aiDialog.providerId = el.value;
      const fl = state.dashboard?.summaries?.['fleet-models'] || {};
      const fe = [...(fl.primary || []), ...(fl.extended || [])].find((p) => (p.providerId || p.id) === el.value);
      state.aiDialog.modelId = fe?.config?.model || fe?.defaultModel || fe?.models?.[0]?.id || '';
      render?.();
    } else if (el.id === 'aidlg-model') {
      state.aiDialog = state.aiDialog || {};
      state.aiDialog.modelId = el.value;
    } else if (el.id === 'aidlg-mode') {
      state.aiDialog = state.aiDialog || {};
      state.aiDialog.dispatchMode = el.value;
    } else if (el.id === 'aidlg-intent') {
      state.aiDialog = state.aiDialog || {};
      state.aiDialog.intent = el.value;
    } else if (el.id === 'ss-product-type') {
      state.specStudio = state.specStudio || {};
      state.specStudio.config = { ...(state.specStudio.config || {}), productType: el.value };
      try {
        const res = await transport.callTool('app_spec_studio_action', { action: 'save_config', productType: el.value });
        const sc = res?.structuredContent || res;
        if (sc?.snapshot) state.specStudio.snapshot = sc.snapshot;
        if (sc?.ok === false) addToast(sc?.guidance || sc?.errorCode || 'Ошибка', 'err');
      } catch (e) { addToast(e?.message || 'Ошибка', 'err'); }
      render?.();
    } else if (el.id === 'ss-source-kind') {
      state.specStudio = state.specStudio || {};
      state.specStudio.sourceKind = el.value;
    } else if (el.id === 'bak-target-select') {
      state.selectedEngTarget = el.value;
      render?.();
    } else if (el.id === 'bak-override-target') {
      const ov = state.dashboard?.summaries?.['backup-handover']?.backupSettings?.projectOverrides || {};
      state.bakOverrideTarget = el.value;
      state.bakProjDraft = ov[String(el.value || '').toLowerCase()] || '';
      state.bakProjInspectPreview = null;
      render?.();
    } else if (el.id === 'bak-use-subfolders') {
      state.bakUseSubfolders = Boolean(el.checked);
    } else if (el.id === 'imp-filter-project') {
      state.impJournal = state.impJournal || {};
      state.impJournal.filterProject = el.value;
      render?.();
    } else if (el.id === 'imp-filter-status') {
      state.impJournal = state.impJournal || {};
      state.impJournal.filterStatus = el.value;
      render?.();
    } else if (el.id === 'imp-filter-track') {
      state.impJournal = state.impJournal || {};
      state.impJournal.filterTrack = el.value;
      render?.();
    } else if (el.id === 'audit-project-select') {
      await handleImprovementJournalAction('audit-select-project', { dataset: { projectId: el.value } }, { state, transport, refreshDashboard, render, addToast });
    } else if (el.id === 'dfmcp-target') {
      state.dfMcp = state.dfMcp || {};
      state.dfMcp.targetId = el.value;
      render?.();
    } else if (el.id === 'dfmcp-search') {
      state.dfMcp = state.dfMcp || {};
      state.dfMcp.query = el.value;
      render?.();
    }
  });
}

export async function handleDualModeCmdkAction(kind, _btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast, setActiveTab } = deps;
  const desktopBlocked = new Set(['open-code-graph', 'open-mcp-installer', 'open-improvement-journal', 'run-nightly-audit', 'run-shelfware-audit', 'open-df-studio-mcp']);
  if (state.dashboard?.hostMode === 'desktop' && state.dashboard?.hostCapabilities?.fullControlCenter !== true && desktopBlocked.has(kind)) {
    addToast?.('Действие недоступно в read-only Desktop режиме', 'warn');
    return true;
  }
  if (kind === 'open-df-studio-mcp') {
    state.operatorMode = false; state.createProjectMode = false; state.specStudioMode = false;
    if (state.viewMode === 'minimal') {
      state.viewMode = 'advanced';
      try { window.localStorage?.setItem('df-cc-view-mode', 'advanced'); } catch {}
    }
    setActiveTab('spec-gate-security');
    render?.();
    return true;
  }
  if (kind === 'open-code-graph') {
    state.operatorMode = false; state.createProjectMode = false;
    if (state.viewMode === 'minimal') { state.minimalTab = 'spec-studio'; state.specStudioMode = false; }
    else { state.specStudioMode = true; }
    render?.();
    return true;
  }
  if (kind === 'open-mcp-installer') {
    state.operatorMode = false; state.createProjectMode = false; state.specStudioMode = false;
    if (state.viewMode === 'minimal') {
      state.viewMode = 'advanced';
      try { window.localStorage?.setItem('df-cc-view-mode', 'advanced'); } catch {}
    }
    setActiveTab('fleet-models');
    render?.();
    return true;
  }
  if (kind === 'open-improvement-journal') {
    state.operatorMode = false; state.createProjectMode = false; state.specStudioMode = false;
    if (state.viewMode === 'minimal') state.minimalTab = 'improvements';
    else setActiveTab('improvement-journal');
    render?.();
    return true;
  }
  if (kind === 'run-nightly-audit' || kind === 'run-shelfware-audit') {
    state.operatorMode = false; state.createProjectMode = false; state.specStudioMode = false;
    if (state.viewMode === 'minimal') state.minimalTab = 'improvements';
    else setActiveTab('improvement-journal');
    render?.();
    const impAction = kind === 'run-nightly-audit' ? 'imp-run-nightly' : 'imp-run-shelfware';
    return await handleImprovementJournalAction(impAction, { dataset: {} }, { state, transport, refreshDashboard, render, addToast });
  }
  return false;
}

export async function handleDualModeClickAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast, setActiveTab } = deps;
  if (action === 'set-view-mode') {
    const nextMode = btn.dataset.mode === 'minimal' ? 'minimal' : 'advanced';
    state.viewMode = nextMode;
    state.operatorMode = false;
    state.createProjectMode = false;
    state.specStudioMode = false;
    try { window.localStorage?.setItem('df-cc-view-mode', nextMode); } catch {}
    if (nextMode === 'advanced' && btn.dataset.targetTab) setActiveTab(btn.dataset.targetTab);
    render();
    return true;
  }
  if (action === 'set-minimal-tab') {
    state.minimalTab = btn.dataset.tab || 'fleet';
    state.operatorMode = false;
    state.createProjectMode = false;
    state.specStudioMode = false;
    render();
    return true;
  }
  if (action === 'open-create-project') {
    state.signalsDrawerOpen = false;
    state.selectedTicketId = null;
    state.operatorMode = false;
    state.specStudioMode = false;
    if (state.viewMode === 'minimal') {
      state.minimalTab = 'create-project';
      state.createProjectMode = false;
    } else {
      state.createProjectMode = true;
    }
    render();
    return true;
  }
  if (action === 'open-spec-studio') {
    state.signalsDrawerOpen = false;
    state.selectedTicketId = null;
    state.operatorMode = false;
    state.createProjectMode = false;
    if (state.viewMode === 'minimal') {
      state.minimalTab = 'spec-studio';
      state.specStudioMode = false;
    } else {
      state.specStudioMode = true;
    }
    render();
    return true;
  }
  if (action === 'open-audit-analytics') {
    state.viewMode = 'advanced';
    state.operatorMode = false;
    state.createProjectMode = false;
    state.specStudioMode = false;
    state.impJournal = { ...(state.impJournal || {}), subtab: 'analytics' };
    setActiveTab?.('improvement-journal');
    render?.();
    return true;
  }
  if (action === 'open-ds-quick') {
    state.dsQuickModalOpen = true;
    render();
    return true;
  }
  if (action === 'open-design-studio-tab') {
    state.dsQuickModalOpen = false;
    state.viewMode = 'advanced';
    state.operatorMode = false;
    state.createProjectMode = false;
    state.specStudioMode = false;
    try { window.localStorage?.setItem('df-cc-view-mode', 'advanced'); } catch {}
    setActiveTab('design-system');
    render();
    return true;
  }
  if (action === 'open-workspace-modal' || action.startsWith('ws-')) {
    return await handleWorkspacePickerAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action === 'open-backup-folder-modal' || action.startsWith('bak-')) {
    return await handleBackupFolderAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('cp-')) {
    return await handleCreateProjectAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('ss-')) {
    return await handleSpecStudioAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('mcp-install-')) {
    return await handleMcpInstallerAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('mimo-gw-')) {
    return await handleMimoGatewayAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('dfmcp-')) {
    return await handleDfStudioMcpAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('cg-')) {
    return await handleCodeGraphAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('imp-') || action.startsWith('audit-')) {
    return await handleImprovementJournalAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('ci-')) {
    return await handleCommercialIdeaAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (action.startsWith('aidlg-')) {
    return await handleAiDialogAction(action, btn, { state, transport, refreshDashboard, render, addToast });
  }
  if (FLEET_LIMIT_ACTIONS.has(action)) {
    return await handleFleetLimitAlertsAction(action, btn, { state, transport, refreshDashboard, render, addToast, setActiveTab });
  }
  if (action === 'probe-fleet') {
    if (state.probingFleet) return true;
    state.probingFleet = true;
    render();
    try {
      const res = await transport.callTool('app_probe_fleet', {});
      await refreshDashboard(true);
      state.lastFleetProbeIso = res?.probedAtUtc || new Date().toISOString();
      const pCnt = res?.providersCount ?? '?';
      const mCnt = res?.modelsCount ?? '?';
      addToast(`Обновлено: ${pCnt} ИИ, ${mCnt} моделей и квоты`);
    } finally {
      state.probingFleet = false;
      render();
    }
    return true;
  }
  if (action === 'refresh-pr-digest' || action === 'approve-pr-gated') {
    const prId = String(btn.dataset.pr || '');
    const prsSummary = state.dashboard?.summaries?.['pr-release-gate'] || {};
    const queuePrs = state.dashboard?.summaries?.['queue-workbenches']?.pullRequests || [];
    const allPrs = [
      ...(prsSummary.pullRequests || []).map((p) => ({ ...p, _repo: p.repoLabel || p.repo || '' })),
      ...(prsSummary.repos || []).flatMap((r) => (r.prs || []).map((p) => ({ ...p, _repo: p.repoLabel || r.repoLabel || r.repo || '' }))),
      ...queuePrs.map((p) => ({ ...p, _repo: p.repoLabel || p.repo || '' })),
    ];
    const match = allPrs.find((p) => {
      const id = String(p.number || p.id || '');
      const key = p._repo ? `${p._repo}#${id}` : id;
      return key === prId || (!prId.includes('#') && id === prId);
    });
    if (!match) {
      addToast(`PR #${prId} не найден в актуальном снимке`, 'err');
      return true;
    }
    const tuple = {
      headSha: match.headSha || match.headRefOid || '',
      baseSha: match.baseSha || match.baseRefOid || '',
      mergeResultSha: match.mergeResultSha || '',
      suiteRunId: match.suiteRunId || '',
    };
    const missing = ['headSha', 'baseSha'].filter((key) => !tuple[key]);
    if (missing.length) {
      addToast(`PR #${prId} заблокирован. Нет данных: ${missing.join(', ')}`, 'err');
      return true;
    }
    if (action === 'refresh-pr-digest') {
      state.prDigests[prId] = computeHbmsDigest(tuple);
      state.prReviewedHeads[prId] = tuple.headSha;
      addToast(`Дайджест H/B/M/S для PR #${prId} обновлён (${state.prDigests[prId].slice(0, 12)})`);
      render();
      return true;
    }
    if (match.ciStatus === 'FAILURE' || match.ciStatus === 'PENDING') {
      addToast(`PR #${prId}: CI не зелёный (${match.ciStatus})`, 'err');
      return true;
    }
    const gate = evaluatePrApproveGate(
      {
        ...tuple,
        reviewedHeadSha: state.prReviewedHeads?.[prId] || match.reviewedHeadSha || '',
      },
      state.prDigests?.[prId] || match.visibleDigest || '',
    );
    if (!gate.allowed) {
      addToast(`Блокировка Approve для PR #${prId}: ${gate.reason}`, 'err');
      return true;
    }
    const sha = match.headSha || match.headRefOid || '';
    const repoLabel = match._repo || 'Development-folder-V.2';
    state.confirmModal = {
      title: `Approve PR #${match.number}?`,
      message: `gh pr review --approve (${sha.slice(0, 12)})`,
      onConfirm: async () => {
        const res = await transport.callTool('app_approve_pr', { number: Number(match.number), repoLabel, expectedHeadSha: sha, confirmAction: true });
        const sc = res?.structuredContent || res;
        if (sc?.ok === false || res?.isError) return addToast(sc?.guidance || sc?.code || 'Ошибка approve', 'err');
        await refreshDashboard?.(true);
        addToast(`PR #${match.number} одобрен`);
      },
    };
    render();
    return true;
  }
  return false;
}
