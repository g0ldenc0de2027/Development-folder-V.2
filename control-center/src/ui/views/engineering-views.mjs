import { esc, fmtBytes, fmtNum, renderStatusPill, renderStructuredResult } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { renderDfStudioMcpPanel } from './df-studio-mcp-panel.mjs';
import { registerView } from './registry.mjs';

function renderTargetSelect(targets = [], selectedId = '', selectId = 'eng-target-select') {
  if (!Array.isArray(targets) || targets.length === 0) {
    return `<select class="select u-min-248" id="${esc(selectId)}" disabled><option value="">Цели не найдены</option></select>`;
  }
  const activeId = targets.some((t) => t.id === selectedId) ? selectedId : targets[0].id;
  return `
    <select class="select u-min-248" id="${esc(selectId)}">
      ${targets.map((t) => `<option value="${esc(t.id)}" ${t.id === activeId ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
    </select>
  `;
}

registerView({
  id: 'projects-factory',
  render(state) {
    const pf = state.dashboard.summaries['projects-factory'] || {};
    const profiles = pf.profiles || [];
    const tiers = pf.tiers || {};
    const ndaLevels = pf.ndaLevels || [];
    const projects = pf.projects || [];
    const targets = pf.targets || [];
    const selectedSet = new Set(state.factorySelectedProfiles || ['ts-web']);
    const curTier = state.factoryTier || 'C2';
    const curRisk = state.factoryRisk || 'Lite';
    const curNda = state.factoryNda || 'private-cloud-ai-ok';

    return `
      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Мастер создания проекта (df new)</div>
            <div class="inline-actions">
              <button type="button" class="btn btn-sm btn-primary" data-action="open-create-project">+ Единый мастер (GitHub + Studio)</button>
              <span class="pill pill-info">${profiles.length} стеков в каталоге</span>
            </div>
          </div>
          <div class="panel-body">
            <div class="field-row">
              <div class="field"><label>Имя проекта (в Projects/)</label><input class="input" id="fac-name" value="${esc(state.factoryName || 'demo-app-v1')}" placeholder="my-service" /></div>
              <div class="field"><label>GitHub-репозиторий (owner/repo или URL)</label><input class="input mono" id="fac-github-repo" value="${esc(state.factoryGithubRepo || '')}" placeholder="g0ldenc0de2027/my-service" /></div>
            </div>
            <div class="field-row">
              <div class="field">
                <label>Tier надёжности</label>
                <select class="select" id="fac-tier">
                  ${Object.entries(tiers).map(([tid, tObj]) => `<option value="${esc(tid)}" ${tid === curTier ? 'selected' : ''}>${esc(tid)} — ${esc(tObj.label)} (${tObj.minCoveragePct}%)</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label>Risk Profile</label>
                <select class="select" id="fac-risk"><option value="Lite" ${curRisk === 'Lite' ? 'selected' : ''}>Lite</option><option value="Full" ${curRisk === 'Full' ? 'selected' : ''}>Full (Spec + OpenAPI + ADR + Runbooks)</option></select>
              </div>
            </div>
            <div class="field-row">
              <div class="field">
                <label>Уровень NDA</label>
                <select class="select" id="fac-nda">
                  ${ndaLevels.map((n) => `<option value="${esc(n)}" ${n === curNda ? 'selected' : ''}>${esc(n)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="field">
              <label>Стек-профили (автоматически читаются из config/project-profiles.json)</label>
              <div class="check-grid">
                ${profiles.map((pr) => `
                  <label class="check-tile">
                    <input type="checkbox" data-action="toggle-fac-profile" data-profile="${esc(pr.id)}" ${selectedSet.has(pr.id) ? 'checked' : ''} />
                    <div><strong>${esc(pr.id)}</strong><div class="section-sub">${esc(pr.category)}</div></div>
                  </label>`).join('')}
              </div>
            </div>
            <div class="sub-box">
              <div class="u-semi u-mb-2">Стартовый план сроков и цены (авто по Tier, если пусто)</div>
              <div class="field-row">
                <div class="field"><label>Старт разработки</label><input class="input" type="date" id="fac-start" value="${esc(state.factoryStart || '')}" /></div>
                <div class="field"><label>Задач (план)</label><input class="input" type="number" min="1" id="fac-tasks" placeholder="авто" value="${esc(state.factoryTasks || '')}" /></div>
                <div class="field"><label>Часов (план)</label><input class="input" type="number" min="1" step="0.5" id="fac-hours" placeholder="авто" value="${esc(state.factoryHours || '')}" /></div>
              </div>
              <div class="field-row">
                <div class="field"><label>Ставка (₽/ч)</label><input class="input" type="number" min="0" id="fac-rate" value="${esc(state.factoryRate ?? '1500')}" /></div>
                <div class="field"><label>Бюджет ИИ ($)</label><input class="input" type="number" min="0" step="10" id="fac-ai" placeholder="авто" value="${esc(state.factoryAi || '')}" /></div>
                <div class="field"><label>Резерв риска (%)</label><input class="input" type="number" min="0" max="100" id="fac-risk-buf" placeholder="авто" value="${esc(state.factoryRiskBuf || '')}" /></div>
              </div>
            </div>
            <label class="inline-actions u-pointer">
              <input type="checkbox" id="fac-client-contour" ${state.factoryClientContour ? 'checked' : ''} />
              <span>Включить клиентский контур (SOW, оферта, акт приёмки, Change Order)</span>
            </label>
            <div class="inline-actions">
              <button class="btn btn-sm" data-action="factory-run" data-mode="scaffold_preview">${dfIcon('search')} Предпросмотр (Dry-Run)</button>
              <button class="btn btn-sm btn-primary" data-action="factory-run" data-mode="scaffold_create">${dfIcon('sparkles')} Создать проект в Projects/</button>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Обнаруженные проекты и синхронизация AGENTS.md</div>
          </div>
          <div class="panel-body">
            <div class="sub-box">
              <div class="inline-actions u-between">
                <span class="section-sub">Синхронизация инструкций ИИ (df agents sync):</span>
                ${renderTargetSelect(targets, state.selectedEngTarget || 'v2:main', 'fac-sync-target')}
              </div>
              <div class="inline-actions">
                <button class="btn btn-sm" data-action="factory-sync-agents" data-mode="agents_sync_preview">Предпросмотр AGENTS.md</button>
                <button class="btn btn-sm btn-ok" data-action="factory-sync-agents" data-mode="agents_sync_apply">Применить AGENTS.md</button>
              </div>
            </div>

            <div class="table-wrap">
              <table class="cc-table">
                <thead><tr><th>Проект в Projects/</th><th>GitHub</th><th>Tier / Risk</th><th>Стеки</th><th></th></tr></thead>
                <tbody>
                  ${projects.length > 0 ? projects.map((p) => `
                    <tr>
                      <td><strong>${esc(p.name)}</strong></td>
                      <td class="mono section-sub">${p.githubRepo?.slug ? `<span class="pill pill-ok">${esc(p.githubRepo.slug)}</span>` : '—'}</td>
                      <td><span class="pill">${esc(p.tier || '—')}</span> <span class="pill">${esc(p.riskProfile || '—')}</span></td>
                      <td class="section-sub">${esc((p.profiles || []).join(', ') || '—')}</td>
                      <td><button class="btn btn-sm" data-action="open-project-analytics" data-project="${esc(p.name)}">${dfIcon('bar-chart')} Сроки и Цена</button></td>
                    </tr>`).join('') : '<tr><td colspan="5" class="section-sub">В папке Projects пока нет проектов</td></tr>'}
                </tbody>
              </table>
            </div>

            ${renderStructuredResult(pf.lastResult)}
          </div>
        </div>
      </div>
    `;
  },
});

registerView({
  id: 'spec-gate-security',
  render(state) {
    const sg = state.dashboard.summaries['spec-gate-security'] || {};
    const targets = sg.targets || [];
    const curTarget = state.selectedEngTarget || (targets[0]?.id || 'v2:main');

    return `
      <div class="panel">
        <div class="panel-head">
          <div class="inline-actions">
            <div class="panel-title">Инженерный контроль ТЗ, Зависимостей, SBOM и Quality Gate</div>
            ${renderTargetSelect(targets, curTarget, 'spec-target-select')}
          </div>
          <div class="inline-actions">
            <label class="inline-actions section-sub"><input type="checkbox" id="spec-strict-chk" ${state.specStrict !== false ? 'checked' : ''} /> Strict</label>
            <select class="select u-w-auto" id="spec-tier-select">
              ${['C1', 'C2', 'C3'].map((t) => `<option value="${t}" ${(state.specTier || 'C2') === t ? 'selected' : ''}>Tier ${t}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="panel-body">
          <div class="cards-grid-compact">
            <div class="sub-box">
              <strong>Spec Lint & Converge</strong>
              <div class="section-sub">Проверка полноты требований, критериев приёмки и трассируемости тестов.</div>
              <div class="inline-actions u-mt-auto">
                <button class="btn btn-sm btn-primary" data-action="eng-check" data-check="spec_lint">${dfIcon('play', { size: 12 })} Spec Lint</button>
                <button class="btn btn-sm" data-action="eng-check" data-check="spec_converge">${dfIcon('play', { size: 12 })} Spec Converge</button>
              </div>
            </div>

            <div class="sub-box">
              <strong>Deps Audit & SBOM (CycloneDX 1.5)</strong>
              <div class="section-sub">Проверка пиннинга версий, lock-файлов, карантина пакетов и генерация PURL SBOM.</div>
              <label class="inline-actions section-sub u-mt-2"><input type="checkbox" id="spec-trivy-chk" ${state.specScanVulns ? 'checked' : ''} /> CVE (Trivy offline)</label>
              <div class="inline-actions u-mt-auto">
                <button class="btn btn-sm btn-primary" data-action="eng-check" data-check="deps_audit">${dfIcon('play', { size: 12 })} Deps Audit</button>
                <button class="btn btn-sm" data-action="eng-check" data-check="deps_sbom">${dfIcon('file-code')} Собрать SBOM</button>
              </div>
            </div>

            <div class="sub-box">
              <strong>Worktree Audit & Full Quality Gate</strong>
              <div class="section-sub">Проверка чистоты ворктри V2 или запуск всех 31 регрессионных наборов в фоне.</div>
              <div class="inline-actions u-mt-auto">
                <button class="btn btn-sm" data-action="eng-check" data-check="task_audit">${dfIcon('search')} Task Audit</button>
                <button class="btn btn-sm btn-ok" data-action="eng-check" data-check="run_quality_gate">${dfIcon('sparkles', { size: 12 })} Full Quality Gate (Фон)</button>
              </div>
            </div>
          </div>

          ${renderStructuredResult(sg.lastCheck)}
        </div>
      </div>
      ${renderDfStudioMcpPanel(state)}
    `;
  },
});

import { renderSharedKbInboxCard, renderSharedKbLocationCard } from './shared-kb-gate.mjs';
import { renderLocalKbSecondBrainPanel } from './local-kb-brain.mjs';
registerView({
  id: 'knowledge-base',
  render(state) {
    const kb = state.dashboard.summaries['knowledge-base'] || {};
    const loc = kb.localKb || {};
    const sh = kb.sharedKb || {};
    const sharedConnected = sh.vaultStatus === 'connected';

    return `
      ${renderSharedKbLocationCard(sh, state.dashboard?.hostCapabilities)}
      ${renderSharedKbInboxCard(sh, state.dashboard?.hostCapabilities)}
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Локальная KB2 (V2)</div>
          <div class="kpi-value">${fmtNum(loc.acceptedCount)} <span class="section-sub">accepted</span></div>
          <div class="kpi-sub">${loc.configured === false ? 'Не привязана: укажите v2Root в workspace-roots.json' : `Черновиков: ${fmtNum(loc.draftCount)} · Schema v${esc(loc.schemaVersion || 1)}`}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Общая Knowledge_Base</div>
          <div class="kpi-value">${fmtNum(sh.recordsCount)} <span class="section-sub">записей</span></div>
          <div class="kpi-sub">${sharedConnected ? `Входящих в inbox: ${fmtNum(sh.inboxPendingCount)}` : 'Общая БЗ не подключена'}</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Поиск и операции Базы Знаний (df kb recall / reflect / radar / brief / index)</div>
          ${(() => {
            const kbCaps = Array.isArray(state.dashboard?.hostCapabilities?.kbActions) ? new Set(state.dashboard.hostCapabilities.kbActions) : null;
            const dis = (cmd) => (kbCaps && !kbCaps.has(cmd) ? ' disabled title="Укажите v2Root в workspace-roots.json или режим только чтения"' : '');
            return `<div class="inline-actions">
            <button class="btn btn-sm" data-action="kb-cmd" data-cmd="radar"${dis('radar')}>${dfIcon('clock')} Радар свежести</button>
            <button class="btn btn-sm" data-action="kb-cmd" data-cmd="brief"${dis('brief')}>${dfIcon('clipboard-check')} Контекстный бриф</button>
            <button class="btn btn-sm" data-action="kb-cmd" data-cmd="reflect"${dis('reflect')}>${dfIcon('sparkles')} Срез Reflect</button>
            <button class="btn btn-sm" data-action="kb-cmd" data-cmd="rebuild_index"${dis('rebuild_index')}>${dfIcon('refresh')} Пересобрать индекс KB2</button>
          </div>`;
          })()}
        </div>
        <div class="panel-body">
          ${(() => {
            const kbCaps = Array.isArray(state.dashboard?.hostCapabilities?.kbActions) ? new Set(state.dashboard.hostCapabilities.kbActions) : null;
            const canPromote = sharedConnected && (!kbCaps || kbCaps.has('promote'));
            const promoteTitle = (!kbCaps || kbCaps.has('promote')) ? '' : ' title="Укажите v2Root в workspace-roots.json или режим только чтения"';
            const canRecall = !kbCaps || kbCaps.has('recall');
            const recallTitle = canRecall ? '' : ' title="Поиск недоступен"';
            return `<div class="inline-actions">
            <input class="input u-flex-240" id="kb-query-input" placeholder="Поисковый запрос по правилам, архитектуре, опыту..." value="${esc(state.kbQuery || '')}" />
            <label class="inline-actions section-sub"><input type="checkbox" id="kb-inc-shared" ${sharedConnected && (state.kbIncShared ?? true) ? 'checked' : ''} ${sharedConnected ? '' : 'disabled'} /> + Общая БЗ</label>
            <label class="inline-actions section-sub"><input type="checkbox" id="kb-inc-drafts" ${state.kbIncDrafts ? 'checked' : ''} /> + Черновики</label>
            <button class="btn btn-sm btn-primary" data-action="kb-cmd" data-cmd="recall"${canRecall ? '' : ' disabled'}${recallTitle}>${dfIcon('search')} Найти</button>
          </div>
          <div class="inline-actions u-mt-2 u-wrap u-gap-2">
            <input class="input mono u-flex-200" id="kb-promote-id" placeholder="ID принятой записи KB2 для promote..." value="${esc(state.kbPromoteId || '')}" />
            <button class="btn btn-sm" data-action="kb-promote" data-dryrun="1"${canPromote ? '' : ' disabled'}${promoteTitle}>Предпросмотр Promote</button>
            <button class="btn btn-sm btn-ok" data-action="kb-promote" data-dryrun="0"${canPromote ? '' : ' disabled'}${promoteTitle}>↗ Отправить в inbox</button>
          </div>`;
          })()}
          ${renderStructuredResult(kb.lastKbResult)}
        </div>
      </div>

      ${renderLocalKbSecondBrainPanel(loc, state)}
    `;
  },
});

registerView({
  id: 'backup-handover',
  render(state) {
    const bh = state.dashboard.summaries['backup-handover'] || {};
    const archives = bh.archives || [];
    const targets = bh.targets || [];
    const auto = bh.autopilotLastRun;
    const selectedTarget = state.selectedEngTarget || 'v2:main';
    const effDest = bh.perTargetDirs?.[selectedTarget] || { dir: bh.backupsDir || '', source: 'default' };
    const freeGb = bh.folderInspection?.freeGb;
    const destLabels = {
      project_override: 'Индивидуальная',
      global_subfolder: 'Общая + подпапка',
      default_subfolder: 'По умолчанию + подпапка',
      global: 'Общая',
      default: 'По умолчанию',
    };

    return `
      ${auto ? `
        <div class="alert-item ${auto.status === 'fail' ? 'alert-warn' : ''}">
          <div>
            <strong>Статус последнего запуска studio-autopilot.ps1:</strong> ${renderStatusPill(auto.status)}
            <div class="section-sub">${esc(auto.timestampUtc)} ${auto.error ? `· ${esc(auto.error)}` : `· Архив: ${esc(auto.archiveFile)}`}</div>
          </div>
        </div>` : ''}

      <div class="panel">
        <div class="panel-head">
          <div class="inline-actions">
            <div class="panel-title">Создание резервной копии и Clean-Room Handover</div>
            ${renderTargetSelect(targets, selectedTarget, 'bak-target-select')}
          </div>
          <div class="inline-actions">
            <button class="btn btn-sm" data-action="open-backup-folder-modal">Папка бэкапов</button>
            <button class="btn btn-sm" data-action="backup-cmd" data-cmd="backup_dryrun">${dfIcon('search')} Dry-Run Бэкапа</button>
            <button class="btn btn-sm" data-action="backup-cmd" data-cmd="backup_drill">${dfIcon('shield-check')} Учение DR</button>
            <button class="btn btn-sm btn-primary" data-action="backup-cmd" data-cmd="backup_run">${dfIcon('database')} Создать ZIP-бэкап</button>
            <button class="btn btn-sm" data-action="backup-cmd" data-cmd="handover_dryrun">${dfIcon('folder')} Предпросмотр Handover</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="sub-box df-between df-wrap">
            <div class="section-sub mono">Назначение: <strong>${esc(effDest.dir || 'не настроено')}</strong></div>
            <div class="inline-actions">
              <span class="pill ${effDest.source === 'project_override' ? 'pill-info' : ''}">${esc(destLabels[effDest.source] || '—')}</span>
              ${freeGb != null ? `<span class="pill ${freeGb < 10 ? 'pill-warn' : 'pill-ok'}">${esc(freeGb)} ГБ свободно</span>` : ''}
            </div>
          </div>
          <div class="kpi-grid">
            <div class="kpi-card">
              <div class="kpi-label">Последнее учение DR</div>
              <div class="kpi-value">${esc(bh.lastDrillStatus || 'Не проводилось')}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">RTO учения</div>
              <div class="kpi-value">${esc(bh.lastRtoMs != null ? `${bh.lastRtoMs} мс` : 'Не измерено')}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">RPO Target</div>
              <div class="kpi-value">${esc(bh.rpoTargetOk === true ? 'Подтверждён' : bh.rpoTargetOk === false ? 'Расхождение' : 'Не измерено')}</div>
            </div>
          </div>
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Архив в общей папке бэкапов</th><th>Размер</th><th>Дата UTC</th><th>SHA-256 Sidecar</th><th>ECDSA Подпись</th><th></th></tr></thead>
              <tbody>
                ${archives.length > 0 ? archives.map((a) => `
                  <tr>
                    <td class="mono"><strong>${esc(a.name)}</strong></td>
                    <td class="mono">${fmtBytes(a.sizeBytes)}</td>
                    <td class="mono section-sub">${esc(String(a.modifiedUtc || '').slice(0, 19).replace('T', ' '))}</td>
                    <td>${a.hasSha256Sidecar ? '<span class="pill pill-ok">.sha256.json</span>' : '<span class="pill pill-danger">нет</span>'}</td>
                    <td>${a.hasSignatureSidecar ? '<span class="pill pill-ok">.sig.json</span>' : '<span class="pill">не подписан</span>'}</td>
                    <td><button class="btn btn-sm" data-action="verify-archive" data-archive="${esc(a.name)}" data-target-id="v2:main">${dfIcon('check', { size: 12 })} Проверить целостность</button></td>
                  </tr>`).join('') : '<tr><td colspan="6" class="section-sub">Архивы резервных копий не найдены</td></tr>'}
              </tbody>
            </table>
          </div>

          ${renderStructuredResult(bh.lastBackupResult)}
        </div>
      </div>

      ${renderCrossIdeM1Panel(state.crossIdeM1 || {})}
    `;
  },
});

function renderCrossIdeM1Panel(cem) {
  const enabled = Boolean(cem.enabled);
  const items = Array.isArray(cem.items) ? cem.items : [];
  const preview = cem.preview || null;
  const revealed = cem.revealed || null;
  const maxBytes = cem.allowExtendedBudget ? 16384 : 8192;

  return `
    <div class="panel" data-cem-panel="m1">
      <div class="panel-head">
        <div>
          <div class="panel-title">Cross-IDE Manual Handoff (M1 · Codex ↔ AntiGravity)</div>
          <div class="section-sub">ТОЛЬКО в памяти сеанса: без записи на диск, сети, буфера обмена, моделей и новых сервисов (CEM-001/003/007/008).</div>
        </div>
        <div class="inline-actions">
          <span class="pill ${enabled ? 'pill-ok' : ''}">${enabled ? 'Включено в сеансе (RAM only)' : 'Выключено по умолчанию'}</span>
          <button class="btn btn-sm ${enabled ? 'btn-danger' : 'btn-primary'}" data-action="cem-toggle">${enabled ? 'Выключить и очистить память' : 'Включить в текущем сеансе'}</button>
        </div>
      </div>
      ${enabled ? `
        <div class="panel-body">
          ${cem.lastErrorCode ? `<div class="alert-item alert-warn"><div><strong>Блокировка M1:</strong> <span class="mono">${esc(cem.lastErrorCode)}</span></div></div>` : ''}
          <div class="split-2">
            <div class="field"><label>project_id</label><input class="input mono" id="cem-project-id" value="${esc(cem.projectId || '')}" placeholder="proj-alpha" /></div>
            <div class="field"><label>repo_id</label><input class="input mono" id="cem-repo-id" value="${esc(cem.repoId || '')}" placeholder="repo-alpha" /></div>
            <div class="field"><label>worktree_id (без пути)</label><input class="input mono" id="cem-worktree-id" value="${esc(cem.worktreeId || '')}" placeholder="wt-main" /></div>
            <div class="field"><label>task_id</label><input class="input mono" id="cem-task-id" value="${esc(cem.taskId || '')}" placeholder="T-396" /></div>
            <div class="field"><label>branch</label><input class="input mono" id="cem-branch" value="${esc(cem.branch || '')}" placeholder="main" /></div>
            <div class="field"><label>head_sha (40 hex)</label><input class="input mono" id="cem-head-sha" value="${esc(cem.headSha || '')}" /></div>
            <div class="field"><label>source_ide</label><select class="select" id="cem-source-ide"><option value="codex" ${cem.sourceIde === 'codex' ? 'selected' : ''}>codex</option><option value="antigravity" ${cem.sourceIde === 'antigravity' ? 'selected' : ''}>antigravity</option></select></div>
            <div class="field"><label>target_ide</label><select class="select" id="cem-target-ide"><option value="antigravity" ${cem.targetIde !== 'codex' ? 'selected' : ''}>antigravity</option><option value="codex" ${cem.targetIde === 'codex' ? 'selected' : ''}>codex</option></select></div>
            <div class="field"><label>Режим получателя</label><select class="select" id="cem-provider-mode"><option value="local" ${cem.targetProviderMode === 'local' ? 'selected' : ''}>local</option><option value="external" ${cem.targetProviderMode === 'external' ? 'selected' : ''}>external</option><option value="unknown" ${!cem.targetProviderMode || cem.targetProviderMode === 'unknown' ? 'selected' : ''}>unknown (блокируется)</option></select></div>
            <div class="field"><label>Язык брифа</label><select class="select" id="cem-lang"><option value="ru" ${cem.lang !== 'en' ? 'selected' : ''}>RU</option><option value="en" ${cem.lang === 'en' ? 'selected' : ''}>EN</option></select></div>
          </div>
          <div class="inline-actions u-mt-2">
            <label><input type="checkbox" id="cem-strict-local" ${cem.strictLocalOnly ? 'checked' : ''} /> strict-local-only</label>
            <label><input type="checkbox" id="cem-ext-budget" ${cem.allowExtendedBudget ? 'checked' : ''} /> Расширенный лимит 16 КиБ (по умолчанию 8 КиБ)</label>
            <button class="btn btn-sm" data-action="cem-register-binding">Зафиксировать привязку (RAM)</button>
          </div>
          <div class="split-2 u-mt-3">
            <div class="field"><label>Секция</label><select class="select" id="cem-item-kind"><option value="goal_constraint">goal_constraint</option><option value="owner_decision">owner_decision</option><option value="observed_fact">observed_fact</option><option value="verification">verification</option><option value="hypothesis">hypothesis</option><option value="open_question_next_step">open_question_next_step</option></select></div>
            <div class="field"><label>Действие</label><select class="select" id="cem-item-action"><option value="keep">keep</option><option value="summarize">summarize</option><option value="exclude">exclude</option></select></div>
            <div class="field"><label>Источник (fragment:id@rev или file:rel#L1-L5)</label><input class="input mono" id="cem-item-source" placeholder="fragment:note-1@r1" /></div>
            <div class="field"><label>Статус проверки (для verification)</label><select class="select" id="cem-item-vstatus"><option value="UNKNOWN">UNKNOWN</option><option value="PASS">PASS</option><option value="FAIL">FAIL</option><option value="NOT_RUN">NOT_RUN</option></select></div>
          </div>
          <div class="field"><label>Содержимое фрагмента (только данные)</label><textarea class="input" id="cem-item-content" rows="2"></textarea></div>
          <div class="field"><label>Ручное изложение (для action=summarize)</label><input class="input" id="cem-item-summary" /></div>
          <div class="inline-actions u-mt-2">
            <button class="btn btn-sm" data-action="cem-add-item">+ Добавить пункт (${items.length})</button>
            <button class="btn btn-sm btn-primary" data-action="cem-preview">Собрать предпросмотр (≤ ${maxBytes} Б)</button>
            <button class="btn btn-sm" data-action="cem-reset">Сбросить и очистить память</button>
          </div>
          ${items.length > 0 ? `<div class="table-wrap u-mt-2"><table class="cc-table"><thead><tr><th>ID</th><th>Секция</th><th>Действие</th><th>Источник</th><th></th></tr></thead><tbody>${items.map((it) => `<tr><td class="mono">${esc(it.id)}</td><td>${esc(it.kind)}</td><td>${esc(it.action)}</td><td class="mono">${esc(it.sourceLabel)}</td><td><button class="btn btn-sm btn-danger" data-action="cem-remove-item" data-cem-id="${esc(it.id)}" aria-label="Удалить элемент">${dfIcon('close', { size: 12 })}</button></td></tr>`).join('')}</tbody></table></div>` : ''}
          ${preview ? `
            <div class="u-mt-3">
              <div class="chips-row">
                <span class="pill pill-info">Предпросмотр: ${esc(preview.byteLength)} / ${esc(preview.maxBytes)} байт UTF-8</span>
                <span class="mono section-sub">SHA-256: ${esc(preview.briefSha256.slice(0, 16))}…</span>
              </div>
              <pre class="code-block u-mt-2 u-pre">${esc(preview.briefText)}</pre>
              <div class="u-mt-2 u-col">
                <label><input type="checkbox" id="cem-conf-wt" ${cem.confirmWt ? 'checked' : ''} /> Подтверждаю рабочее дерево <span class="mono">${esc(cem.worktreeId || '')}</span> в целевой IDE</label>
                <label><input type="checkbox" id="cem-conf-mode" ${cem.confirmMode ? 'checked' : ''} /> Подтверждаю режим провайдера (<span class="mono">${esc(cem.targetProviderMode || 'unknown')}</span>) и целевую IDE (<span class="mono">${esc(cem.targetIde || 'antigravity')}</span>)</label>
                <label><input type="checkbox" id="cem-conf-right" ${cem.confirmRight ? 'checked' : ''} /> Подтверждаю право передать выбранные данные вручную</label>
              </div>
              <div class="inline-actions u-mt-2">
                <button class="btn btn-sm btn-primary" data-action="cem-confirm">Показать бриф для ручного копирования</button>
              </div>
            </div>` : ''}
          ${revealed ? `
            <div class="u-mt-3">
              <div class="pill pill-ok">Готово для ручного копирования человеком (${esc(revealed.byteLength)} байт UTF-8 · SHA-256 ${esc(revealed.briefSha256.slice(0, 16))}…)</div>
              <textarea class="input mono u-mt-2" readonly rows="10">${esc(revealed.briefText)}</textarea>
            </div>` : ''}
        </div>` : ''}
    </div>
  `;
}

registerView({
  id: 'extensions-system',
  render(state) {
    const extData = state.dashboard.summaries['extensions-system'] || {};
    const extensions = extData.extensions || [];
    const targets = extData.targets || [];
    const arch = extData.architecture || {};

    return `
      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">Zero-Code Студия Расширений Папки Разработчика</div>
            <div class="section-sub">Новые команды добавляются декларативно через <code>config/control-center/extensions.json</code> или кнопку справа — без правки кода UI.</div>
          </div>
          <div class="inline-actions">
            <button class="btn btn-sm" data-action="rebuild-panel">${dfIcon('refresh')} Горячая пересборка UI</button>
            <button class="btn btn-sm btn-primary" data-action="open-add-extension">+ Добавить команду</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="cards-grid">
            ${extensions.map((ext) => `
              <div class="provider-card" data-ext-card="${esc(ext.id)}">
                <div class="provider-top">
                  <div>
                    <div class="provider-name">${esc(ext.title)}</div>
                    <div class="provider-meta">
                      <span class="pill pill-info">${esc(ext.category)}</span>
                      <span class="pill mono">df ${esc((ext.subcommand || []).join(' '))}</span>
                      ${ext.custom ? '<span class="pill pill-warn">Custom</span>' : '<span class="pill pill-ok">Repo Built-in</span>'}
                    </div>
                  </div>
                  ${ext.custom ? `<button class="btn btn-sm btn-danger" data-action="remove-extension" data-ext="${esc(ext.id)}" aria-label="Удалить расширение">${dfIcon('close', { size: 12 })}</button>` : ''}
                </div>
                <div class="section-sub">${esc(ext.description)}</div>
                ${ext.acceptsTargetProject ? `
                  <div class="field">
                    <label>Целевой проект</label>
                    <select class="select" data-ext-target="1">
                      ${targets.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('')}
                    </select>
                  </div>` : ''}
                ${(ext.parameters || []).map((p) => `
                  <div class="field">
                    <label>${esc(p.label)} (${esc(p.flag)})</label>
                    <input class="input" data-ext-param="${esc(p.name)}" type="${p.type === 'number' ? 'number' : 'text'}" value="${esc(p.default ?? '')}" />
                  </div>`).join('')}
                <div class="inline-actions u-end-self">
                  <button class="btn btn-sm btn-primary" data-action="run-extension" data-ext="${esc(ext.id)}">${dfIcon('play', { size: 12 })} Выполнить</button>
                </div>
              </div>`).join('')}
          </div>

          ${renderStructuredResult(extData.lastExtensionRun)}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><div class="panel-title">Архитектурная диагностика Control Center v${esc(arch.pluginVersion || '1.0.0')}</div></div>
        <div class="panel-body">
          <div class="chips-row">
            <span class="pill pill-ok">Модулей в реестре: ${esc(arch.registeredModulesCount)}</span>
            <span class="pill pill-info">MCP Инструментов: ${esc(arch.registeredToolsCount)}</span>
            <span class="meta-chip ${arch.rootsStatus?.v2 ? 'is-ok' : 'is-danger'}">V2 Root: ${arch.rootsStatus?.v2 ? 'OK' : 'Missing'}</span>
            <span class="meta-chip ${arch.rootsStatus?.kb ? 'is-ok' : 'is-warn'}">Shared KB: ${arch.rootsStatus?.kb ? 'Connected' : 'Missing'}</span>
            <span class="meta-chip ${arch.rootsStatus?.hub ? 'is-ok' : 'is-warn'}">Orchestrator Hub: ${arch.rootsStatus?.hub ? 'Connected' : 'Missing'}</span>
          </div>
        </div>
      </div>
    `;
  },
});

registerView({
  id: 'template-evolution',
  render(state) {
    const te = state.dashboard?.summaries?.['template-evolution'] || {};
    const counts = te.counts || { pending: 0, accepted: 0, rejected: 0 };
    const pendingItems = te.pendingItems || [];
    const acceptedItems = te.acceptedItems || [];

    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label"><span>Входящие (pending)</span>${counts.pending > 0 ? '<span class="pill pill-warn">ТРИАЖ</span>' : '<span class="pill pill-ok">CLEAN</span>'}</div>
          <div class="kpi-value">${fmtNum(counts.pending)}</div>
          <div class="kpi-sub">data/template-inbox/pending/</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Принято в Эталон</span></div>
          <div class="kpi-value">${fmtNum(counts.accepted)}</div>
          <div class="kpi-sub">Созданы task-brief.md</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Отклонено</span></div>
          <div class="kpi-value">${fmtNum(counts.rejected)}</div>
          <div class="kpi-sub">data/template-inbox/rejected/</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">Двусторонняя эволюция Эталона (df template)</div>
            <div class="section-sub">Сверка дрейфа, входящих предложений из рабочих копий и безопасный 3-way upgrade с откатом.</div>
          </div>
          <div class="inline-actions">
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="diff">${dfIcon('search')} Проверить дрейф (diff)</button>
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="check_updates">${dfIcon('refresh')} Проверить обновления</button>
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="inbox_list">${dfIcon('folder')} Список Inbox</button>
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="upgrade_dryrun">${dfIcon('shield-check')} Upgrade Dry-Run</button>
            <button class="btn btn-sm btn-primary" data-action="template-cmd" data-cmd="upgrade_apply">⬆ Применить Upgrade</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>ID</th><th>Улучшение</th><th>Категория</th><th>Приоритет</th><th>Источник</th><th>Файлов</th></tr></thead>
              <tbody>
                ${pendingItems.length > 0 ? pendingItems.map((it) => `
                  <tr>
                    <td class="mono"><strong>${esc(it.id)}</strong></td>
                    <td>${esc(it.title)}</td>
                    <td><span class="pill pill-info">${esc(it.category)}</span></td>
                    <td><span class="pill">${esc(it.severity)}</span></td>
                    <td class="section-sub">${esc(it.sourceLabel)}</td>
                    <td class="mono">${fmtNum(it.filesCount)}</td>
                  </tr>`).join('') : '<tr><td colspan="6" class="section-sub">Очередь template-inbox/pending пуста.</td></tr>'}
              </tbody>
            </table>
          </div>

          ${acceptedItems.length > 0 ? `
            <div class="sub-box">
              <div class="panel-title u-fs-sm">Последние принятые наработки (${acceptedItems.length})</div>
              <div class="chips-row">
                ${acceptedItems.map((it) => `<span class="pill pill-ok">${esc(it.id)}: ${esc(it.title)}</span>`).join('')}
              </div>
            </div>` : ''}

          ${renderStructuredResult(te.lastActionResult)}
        </div>
      </div>
    `;
  },
});
