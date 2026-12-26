/**
 * Delegated UI action & keyboard triage handlers for DF Quality Combine Wave 3.
 * Enforces honest error reporting: every action checks sc?.ok === false || res?.isError
 * and emits an error toast (never green on failure).
 */

function isEditableTarget(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable);
}

function unwrapTool(res) {
  return res?.structuredContent || res || {};
}

function isFail(res, sc) {
  return Boolean(res?.isError || sc?.ok === false);
}

function errMsg(sc, fallback) {
  return String(sc?.guidance || sc?.error || sc?.code || fallback);
}

export async function handleAuditAnalyticsAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  state.impJournal = state.impJournal || {};
  const ui = state.impJournal;

  if (action === 'audit-drill-subindex') {
    const key = String(btn?.dataset?.subindex || '');
    ui.activeSubindex = ui.activeSubindex === key ? '' : key;
    render?.();
    return true;
  }

  if (action === 'audit-triage-step') {
    const dir = Number(btn?.dataset?.dir) < 0 ? -1 : 1;
    const total = Number(ui.triageRowCount) || 0;
    if (total > 0) {
      const cur = Number.isInteger(ui.triageIdx) ? ui.triageIdx : -1;
      ui.triageIdx = cur < 0
        ? (dir < 0 ? total - 1 : 0)
        : (cur + dir + total) % total;
      render?.();
    }
    return true;
  }

  if (action === 'audit-run-combine') {
    if (ui.combineBusy) return true;
    const profile = ['A1', 'A2', 'A3'].includes(String(btn?.dataset?.profile || 'A1').toUpperCase())
      ? String(btn.dataset.profile).toUpperCase()
      : 'A1';
    ui.combineBusy = true;
    ui.combineStatus = { status: 'running', profile, message: `Запущен аудит ${profile}…` };
    render?.();
    try {
      if (!transport?.callTool) {
        ui.combineStatus = { status: 'failed', profile, message: 'Транспорт недоступен для запуска аудита.' };
        addToast?.('Транспорт недоступен для запуска аудита', 'err');
        return true;
      }
      const projectId = ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : 'v2:main';
      const res = await transport.callTool('app_improvement_journal_action', {
        action: 'run_combine_audit',
        profile,
        projectId,
        maxShards: profile === 'A3' ? 4 : 2,
      });
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        const msg = errMsg(sc, `Ошибка запуска аудита ${profile}`);
        ui.combineStatus = { status: sc?.status || 'failed', profile, message: msg };
        addToast?.(msg, 'err');
        return true;
      }
      const st = sc?.shardStats || {};
      const vs = sc?.verificationStats || {};
      const runStatus = String(sc?.status || 'complete');
      ui.combineStatus = {
        status: runStatus,
        profile,
        runId: sc?.run?.id || '',
        message: `${sc?.run?.id || profile}: ${runStatus} · шарды ${st.completed ?? 0}/${st.planned ?? 0} · подтверждено ${vs.verified ?? 0} · опровергнуто ${vs.refuted ?? 0}`,
      };
      if (sc?.run) ui.lastCombineRun = sc.run;
      await refreshDashboard?.(true);
      const isPartialOrBad = runStatus === 'failed' || runStatus === 'zero_coverage';
      addToast?.(ui.combineStatus.message, isPartialOrBad ? 'err' : (runStatus === 'partial' ? 'warn' : 'ok'));
    } catch (err) {
      const msg = `Ошибка аудита ${profile}: ${err?.message || err}`;
      ui.combineStatus = { status: 'failed', profile, message: msg };
      addToast?.(msg, 'err');
    } finally {
      ui.combineBusy = false;
      render?.();
    }
    return true;
  }

  if (action === 'audit-run-diff') {
    const doc = typeof document !== 'undefined' ? document : null;
    const runIdA = String(doc?.getElementById('audit-diff-a')?.value || ui.diffRunIdA || btn?.dataset?.runA || '').trim();
    const runIdB = String(doc?.getElementById('audit-diff-b')?.value || ui.diffRunIdB || btn?.dataset?.runB || '').trim();
    ui.diffRunIdA = runIdA;
    ui.diffRunIdB = runIdB;
    if (!runIdA || !runIdB) {
      addToast?.('Выберите два запуска аудита для сравнения', 'err');
      return true;
    }
    try {
      const res = await transport.callTool('app_improvement_journal_action', { action: 'diff_audit_runs', runIdA, runIdB });
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Не удалось сравнить запуски аудита'), 'err');
        return true;
      }
      ui.diffResult = sc;
      addToast?.(`Сравнение ${runIdA} → ${runIdB} готово`);
    } catch (err) {
      addToast?.(`Ошибка сравнения аудитов: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'audit-suppress-finding') {
    const fp = String(btn?.dataset?.fp || '').trim();
    const projectId = String(btn?.dataset?.projectId || (ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : 'v2:main'));
    const vendor = String(btn?.dataset?.vendor || '');
    const evidenceHash = String(btn?.dataset?.snippetHash || '');
    if (!fp) {
      addToast?.('Нет fingerprint для подавления находки', 'err');
      return true;
    }
    try {
      const res = await transport.callTool('app_improvement_journal_action', {
        action: 'suppress_audit_finding',
        projectId,
        fingerprint: fp,
        kind: 'not_useful',
        reason: 'Помечено как неполезное через триаж DF Quality Combine.',
        vendor,
        evidenceHash,
        ttlDays: 30,
      });
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Не удалось подавить находку'), 'err');
        return true;
      }
      const suppId = sc?.suppression?.id;
      ui.lastSuppression = { id: suppId, fingerprint: fp, projectId };
      ui.auditDetail = null;
      await refreshDashboard?.(true);
      addToast?.(`Находка помечена «Неполезно» (#${suppId}) — доступно Undo.`);
    } catch (err) {
      addToast?.(`Ошибка подавления находки: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'audit-undo-suppression') {
    const suppId = Number(btn?.dataset?.suppressionId || ui.lastSuppression?.id || 0);
    if (!Number.isInteger(suppId) || suppId < 1) {
      addToast?.('Нет подавления для отмены', 'err');
      return true;
    }
    try {
      const res = await transport.callTool('app_improvement_journal_action', {
        action: 'revoke_audit_suppression',
        suppressionId: suppId,
      });
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Не удалось отменить подавление'), 'err');
        return true;
      }
      ui.lastSuppression = null;
      ui.auditDetail = null;
      await refreshDashboard?.(true);
      addToast?.(`Подавление #${suppId} отменено (Undo).`);
    } catch (err) {
      addToast?.(`Ошибка Undo подавления: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'audit-load-vendors') {
    const projectId = ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : '';
    const startToken = Number(ui.auditReqToken) || 0;
    try {
      const res = await transport.callTool('app_improvement_journal_action', { action: 'get_vendor_scoreboard', projectId });
      if ((Number(ui.auditReqToken) || 0) !== startToken) return true;
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Не удалось загрузить рейтинг вендоров'), 'err');
        return true;
      }
      ui.vendorScoreboard = sc;
      addToast?.(`Рейтинг ИИ-вендоров обновлён (${sc?.vendors?.length ?? 0})`);
    } catch (err) {
      addToast?.(`Ошибка загрузки рейтинга вендоров: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'audit-load-hotspots') {
    const projectId = ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : '';
    const startToken = Number(ui.auditReqToken) || 0;
    try {
      const res = await transport.callTool('app_improvement_journal_action', { action: 'get_hotspot_map', projectId, limit: 20 });
      if ((Number(ui.auditReqToken) || 0) !== startToken) return true;
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Не удалось построить карту hotspot-ов'), 'err');
        return true;
      }
      ui.hotspotMap = sc;
      addToast?.(`Hotspot Map: ${sc?.hotspots?.length ?? 0} зон риска`);
    } catch (err) {
      addToast?.(`Ошибка Hotspot Map: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'audit-plan-waves') {
    const projectId = ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : '';
    const startToken = Number(ui.auditReqToken) || 0;
    try {
      const res = await transport.callTool('app_improvement_journal_action', { action: 'plan_remediation_waves', projectId });
      if ((Number(ui.auditReqToken) || 0) !== startToken) return true;
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Не удалось построить план волн'), 'err');
        return true;
      }
      ui.wavePlan = sc;
      addToast?.(`Dry-Run план: ${sc?.waves?.length ?? 0} волн, конфликтов разведено ${sc?.conflictAvoidedCount ?? 0}`);
    } catch (err) {
      addToast?.(`Ошибка планирования волн: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'audit-load-trace') {
    const projectId = ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : '';
    const startToken = Number(ui.auditReqToken) || 0;
    try {
      const res = await transport.callTool('app_improvement_journal_action', { action: 'get_audit_trace_links', projectId });
      if ((Number(ui.auditReqToken) || 0) !== startToken) return true;
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Не удалось загрузить трассировку IMP-PR-AUD'), 'err');
        return true;
      }
      ui.traceLinks = sc;
      addToast?.(`Трассировка IMP-PR-AUD: ${sc?.totalLinks ?? 0} связей`);
    } catch (err) {
      addToast?.(`Ошибка трассировки: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'audit-run-hygiene') {
    if (ui.hygieneBusy) return true;
    ui.hygieneBusy = true;
    render?.();
    try {
      const projectId = ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : 'v2:main';
      const res = await transport.callTool('app_improvement_journal_action', {
        action: 'run_live_hygiene',
        projectId,
        closeStaleBaseline: true,
      });
      const sc = unwrapTool(res);
      if (isFail(res, sc)) {
        addToast?.(errMsg(sc, 'Ошибка Live Hygiene'), 'err');
        return true;
      }
      ui.hygieneResult = sc;
      await refreshDashboard?.(true);
      addToast?.(`Live Hygiene: закрыто ${sc?.totalClosed ?? 0} (L3 пропущено: ${sc?.skippedL3Ids?.length ?? 0})`);
    } catch (err) {
      addToast?.(`Ошибка Live Hygiene: ${err?.message || err}`, 'err');
    } finally {
      ui.hygieneBusy = false;
      render?.();
    }
    return true;
  }

  return false;
}

export function handleAuditKeyboardTriage(ev, deps = {}) {
  const { state, render } = deps;
  const viewKey = state?.activeTab || state?.activeView;
  if (!state || viewKey !== 'improvement-journal') return false;
  if (ev?.ctrlKey || ev?.metaKey || ev?.altKey) return false;
  if (isEditableTarget(ev?.target)) return false;
  const key = String(ev?.key || '').toLowerCase();
  const isJ = ev?.code === 'KeyJ' || key === 'j';
  const isK = ev?.code === 'KeyK' || key === 'k';
  if (!isJ && !isK) return false;
  state.impJournal = state.impJournal || {};
  const ui = state.impJournal;
  if (ui.subtab !== 'analytics') return false;
  const total = Number(ui.triageRowCount) || 0;
  if (total <= 0) return false;
  ev.preventDefault?.();
  const cur = Number.isInteger(ui.triageIdx) ? ui.triageIdx : -1;
  ui.triageIdx = cur < 0
    ? (isK ? total - 1 : 0)
    : (isJ ? (cur + 1) % total : (cur - 1 + total) % total);
  render?.();
  return true;
}
