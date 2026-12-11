import { esc, fmtBytes, fmtNum, renderStatusPill, renderStructuredResult } from '../components.mjs';
import { registerView } from './registry.mjs';

function renderTargetSelect(targets = [], selectedId = '', selectId = 'eng-target-select') {
  return `
    <select class="select" style="width:auto;min-width:250px;" id="${esc(selectId)}">
      ${targets.map((t) => `<option value="${esc(t.id)}" ${t.id === selectedId ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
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

    return `
      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Мастер создания проекта (df new)</div>
            <span class="pill pill-info">${profiles.length} стеков в каталоге</span>
          </div>
          <div class="panel-body">
            <div class="field-row">
              <div class="field"><label>Имя проекта (в Projects/)</label><input class="input" id="fac-name" value="${esc(state.factoryName || 'demo-app-v1')}" placeholder="my-service" /></div>
              <div class="field">
                <label>Tier надёжности</label>
                <select class="select" id="fac-tier">
                  ${Object.entries(tiers).map(([tid, tObj]) => `<option value="${esc(tid)}" ${tid === 'C2' ? 'selected' : ''}>${esc(tid)} — ${esc(tObj.label)} (${esc(tObj.minCoveragePct)}%)</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="field-row">
              <div class="field">
                <label>Risk Profile</label>
                <select class="select" id="fac-risk"><option value="Lite">Lite</option><option value="Full">Full (Spec + OpenAPI + ADR + Runbooks)</option></select>
              </div>
              <div class="field">
                <label>Уровень NDA</label>
                <select class="select" id="fac-nda">
                  ${ndaLevels.map((n) => `<option value="${esc(n)}" ${n === 'private-cloud-ai-ok' ? 'selected' : ''}>${esc(n)}</option>`).join('')}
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
              <div style="font-weight:600;margin-bottom:6px;">Стартовый план сроков и цены (авто по Tier, если пусто)</div>
              <div class="field-row">
                <div class="field"><label>Старт разработки</label><input class="input" type="date" id="fac-start" /></div>
                <div class="field"><label>Задач (план)</label><input class="input" type="number" min="1" id="fac-tasks" placeholder="авто" /></div>
                <div class="field"><label>Часов (план)</label><input class="input" type="number" min="1" step="0.5" id="fac-hours" placeholder="авто" /></div>
              </div>
              <div class="field-row">
                <div class="field"><label>Ставка (₽/ч)</label><input class="input" type="number" min="0" id="fac-rate" value="1500" /></div>
                <div class="field"><label>Бюджет ИИ ($)</label><input class="input" type="number" min="0" step="10" id="fac-ai" placeholder="авто" /></div>
                <div class="field"><label>Резерв риска (%)</label><input class="input" type="number" min="0" max="100" id="fac-risk-buf" placeholder="авто" /></div>
              </div>
            </div>
            <label class="inline-actions" style="cursor:pointer;">
              <input type="checkbox" id="fac-client-contour" />
              <span>Включить клиентский контур (SOW, оферта, акт приёмки, Change Order)</span>
            </label>
            <div class="inline-actions">
              <button class="btn btn-sm" data-action="factory-run" data-mode="scaffold_preview">🔍 Предпросмотр (Dry-Run)</button>
              <button class="btn btn-sm btn-primary" data-action="factory-run" data-mode="scaffold_create">🚀 Создать проект в Projects/</button>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Обнаруженные проекты и синхронизация AGENTS.md</div>
          </div>
          <div class="panel-body">
            <div class="sub-box">
              <div class="inline-actions" style="justify-content:space-between;">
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
                <thead><tr><th>Проект в Projects/</th><th>Tier / Risk</th><th>Стеки</th><th></th></tr></thead>
                <tbody>
                  ${projects.length > 0 ? projects.map((p) => `
                    <tr>
                      <td><strong>${esc(p.name)}</strong></td>
                      <td><span class="pill">${esc(p.tier || '—')}</span> <span class="pill">${esc(p.riskProfile || '—')}</span></td>
                      <td class="section-sub">${esc((p.profiles || []).join(', ') || '—')}</td>
                      <td><button class="btn btn-sm" data-action="open-project-analytics" data-project="${esc(p.name)}">📊 Сроки и Цена</button></td>
                    </tr>`).join('') : '<tr><td colspan="4" class="section-sub">В папке Projects пока нет проектов</td></tr>'}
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
            <label class="inline-actions section-sub"><input type="checkbox" id="spec-strict-chk" checked /> Strict</label>
            <select class="select" style="width:auto;" id="spec-tier-select"><option value="C1">Tier C1</option><option value="C2" selected>Tier C2</option><option value="C3">Tier C3</option></select>
          </div>
        </div>
        <div class="panel-body">
          <div class="cards-grid-compact">
            <div class="sub-box">
              <strong>Spec Lint & Converge</strong>
              <div class="section-sub">Проверка полноты требований, критериев приёмки и трассируемости тестов.</div>
              <div class="inline-actions" style="margin-top:auto;">
                <button class="btn btn-sm btn-primary" data-action="eng-check" data-check="spec_lint">▶ Spec Lint</button>
                <button class="btn btn-sm" data-action="eng-check" data-check="spec_converge">▶ Spec Converge</button>
              </div>
            </div>

            <div class="sub-box">
              <strong>Deps Audit & SBOM (CycloneDX 1.5)</strong>
              <div class="section-sub">Проверка пиннинга версий, lock-файлов, карантина пакетов и генерация PURL SBOM.</div>
              <div class="inline-actions" style="margin-top:auto;">
                <button class="btn btn-sm btn-primary" data-action="eng-check" data-check="deps_audit">▶ Deps Audit</button>
                <button class="btn btn-sm" data-action="eng-check" data-check="deps_sbom">📦 Собрать SBOM</button>
              </div>
            </div>

            <div class="sub-box">
              <strong>Worktree Audit & Full Quality Gate</strong>
              <div class="section-sub">Проверка чистоты ворктри V2 или запуск всех 31 регрессионных наборов в фоне.</div>
              <div class="inline-actions" style="margin-top:auto;">
                <button class="btn btn-sm" data-action="eng-check" data-check="task_audit">🔍 Task Audit</button>
                <button class="btn btn-sm btn-ok" data-action="eng-check" data-check="run_quality_gate">⚡ Full Quality Gate (Фон)</button>
              </div>
            </div>
          </div>

          ${renderStructuredResult(sg.lastCheck)}
        </div>
      </div>
    `;
  },
});

registerView({
  id: 'knowledge-base',
  render(state) {
    const kb = state.dashboard.summaries['knowledge-base'] || {};
    const loc = kb.localKb || {};
    const sh = kb.sharedKb || {};

    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Локальная KB2 (V2)</div>
          <div class="kpi-value">${fmtNum(loc.acceptedCount)} <span class="section-sub">accepted</span></div>
          <div class="kpi-sub">Черновиков: ${fmtNum(loc.draftCount)} · Schema v${esc(loc.schemaVersion || 1)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Общая Knowledge_Base</div>
          <div class="kpi-value">${fmtNum(sh.recordsCount)} <span class="section-sub">записей</span></div>
          <div class="kpi-sub">${sh.configured ? `Входящих в inbox: ${fmtNum(sh.inboxPendingCount)}` : 'Репозиторий не обнаружен'}</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Поиск и операции Базы Знаний (df kb recall / reflect / index)</div>
          <div class="inline-actions">
            <button class="btn btn-sm" data-action="kb-cmd" data-cmd="reflect">🧠 Срез Reflect</button>
            <button class="btn btn-sm" data-action="kb-cmd" data-cmd="rebuild_index">🔄 Пересобрать индекс KB2</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="inline-actions">
            <input class="input" style="flex:1;min-width:220px;" id="kb-query-input" placeholder="Поисковый запрос по правилам, архитектуре, опыту..." value="${esc(state.kbQuery || '')}" />
            <label class="inline-actions section-sub"><input type="checkbox" id="kb-inc-shared" ${sh.configured ? 'checked' : ''} /> + Общая БЗ</label>
            <label class="inline-actions section-sub"><input type="checkbox" id="kb-inc-drafts" /> + Черновики</label>
            <button class="btn btn-sm btn-primary" data-action="kb-cmd" data-cmd="recall">🔎 Найти</button>
          </div>
          ${renderStructuredResult(kb.lastKbResult)}
        </div>
      </div>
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
            ${renderTargetSelect(targets, state.selectedEngTarget || 'v2:main', 'bak-target-select')}
          </div>
          <div class="inline-actions">
            <button class="btn btn-sm" data-action="backup-cmd" data-cmd="backup_dryrun">🔍 Dry-Run Бэкапа</button>
            <button class="btn btn-sm btn-primary" data-action="backup-cmd" data-cmd="backup_run">💾 Создать ZIP-бэкап</button>
            <button class="btn btn-sm" data-action="backup-cmd" data-cmd="handover_dryrun">📦 Предпросмотр Handover</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Архив в Backups/</th><th>Размер</th><th>Дата UTC</th><th>SHA-256 Sidecar</th><th>ECDSA Подпись</th><th></th></tr></thead>
              <tbody>
                ${archives.length > 0 ? archives.map((a) => `
                  <tr>
                    <td class="mono"><strong>${esc(a.name)}</strong></td>
                    <td class="mono">${fmtBytes(a.sizeBytes)}</td>
                    <td class="mono section-sub">${esc(String(a.modifiedUtc || '').slice(0, 19).replace('T', ' '))}</td>
                    <td>${a.hasSha256Sidecar ? '<span class="pill pill-ok">.sha256.json</span>' : '<span class="pill pill-danger">нет</span>'}</td>
                    <td>${a.hasSignatureSidecar ? '<span class="pill pill-ok">.sig.json</span>' : '<span class="pill">не подписан</span>'}</td>
                    <td><button class="btn btn-sm" data-action="verify-archive" data-archive="${esc(a.name)}">✓ Проверить целостность</button></td>
                  </tr>`).join('') : '<tr><td colspan="6" class="section-sub">Архивы резервных копий не найдены</td></tr>'}
              </tbody>
            </table>
          </div>

          ${renderStructuredResult(bh.lastBackupResult)}
        </div>
      </div>
    `;
  },
});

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
            <button class="btn btn-sm" data-action="rebuild-panel">🔄 Горячая пересборка UI</button>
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
                  ${ext.custom ? `<button class="btn btn-sm btn-danger" data-action="remove-extension" data-ext="${esc(ext.id)}">✕</button>` : ''}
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
                <div class="inline-actions" style="margin-top:auto;justify-content:flex-end;">
                  <button class="btn btn-sm btn-primary" data-action="run-extension" data-ext="${esc(ext.id)}">▶ Выполнить</button>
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
            <span class="pill ${arch.rootsStatus?.v2 ? 'pill-ok' : 'pill-danger'}">V2 Root: ${arch.rootsStatus?.v2 ? 'OK' : 'Missing'}</span>
            <span class="pill ${arch.rootsStatus?.kb ? 'pill-ok' : 'pill-warn'}">Shared KB: ${arch.rootsStatus?.kb ? 'Connected' : 'Missing'}</span>
            <span class="pill ${arch.rootsStatus?.hub ? 'pill-ok' : 'pill-warn'}">Orchestrator Hub: ${arch.rootsStatus?.hub ? 'Connected' : 'Missing'}</span>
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
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="diff">🔍 Проверить дрейф (diff)</button>
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="check_updates">🔄 Проверить обновления</button>
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="inbox_list">📥 Список Inbox</button>
            <button class="btn btn-sm" data-action="template-cmd" data-cmd="upgrade_dryrun">🧪 Upgrade Dry-Run</button>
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
              <div class="panel-title" style="font-size:12px;">Последние принятые наработки (${acceptedItems.length})</div>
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
