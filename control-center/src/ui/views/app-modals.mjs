import { renderCommandPaletteModal } from '../command-palette.mjs';
import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { renderBackupFolderModal } from './backup-folder-modal.mjs';
import { renderDesignStudioQuickModal } from './design-studio-quick-modal.mjs';
import { renderQuotaActionModal } from './fleet-limit-alerts.mjs';
import { renderSharedKbGateModal, shouldShowSharedKbGate } from './shared-kb-gate.mjs';
import { renderWorkspacePickerModal } from './workspace-picker-modal.mjs';
export function renderAppModals(state) {
  if (state.cmdPaletteOpen) {
    return renderCommandPaletteModal(state);
  }
  if (state.confirmModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-confirm" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-confirm">${esc(state.confirmModal.title)}</strong><button type="button" class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body"><div>${esc(state.confirmModal.message)}</div></div>
          <div class="modal-foot">
            <button type="button" class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button type="button" class="btn btn-sm btn-danger" data-action="confirm-modal-ok">Подтвердить</button>
          </div>
        </div>
      </div>`;
  }
  if (state.dsQuickModalOpen) {
    return renderDesignStudioQuickModal(state.dashboard, state);
  }
  if (state.workspaceModalOpen) {
    return renderWorkspacePickerModal(state.dashboard, state);
  }
  if (state.backupFolderModalOpen) {
    return renderBackupFolderModal(state.dashboard, state);
  }
  if (state.quotaModalProviderId) {
    return renderQuotaActionModal(state.dashboard, state);
  }
  if (shouldShowSharedKbGate(state)) {
    return renderSharedKbGateModal(state);
  }
  if (state.pricingModal) {
    const pm = state.pricingModal;
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-pricing" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-pricing">Тариф модели: ${esc(pm.modelKey)}</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>Input $/1M</label><input class="input" type="number" step="0.001" id="pm-in" value="${esc(pm.inputPer1M)}" /></div>
              <div class="field"><label>Cached $/1M</label><input class="input" type="number" step="0.001" id="pm-cached" value="${esc(pm.cachedInputPer1M)}" /></div>
              <div class="field"><label>Output $/1M</label><input class="input" type="number" step="0.001" id="pm-out" value="${esc(pm.outputPer1M)}" /></div>
            </div>
            <div class="field">
              <label>Режим биллинга</label>
              <select class="select" id="pm-mode">
                <option value="subscription_included" ${pm.billingMode === 'subscription_included' ? 'selected' : ''}>Включено в подписку (справочный API-эквивалент)</option>
                <option value="api_payg" ${pm.billingMode === 'api_payg' ? 'selected' : ''}>API Pay-As-You-Go</option>
              </select>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="save-price">Сохранить тариф</button>
          </div>
        </div>
      </div>`;
  }
  if (state.addProviderModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-add-provider" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-add-provider">Добавить новый ИИ / IDE провайдер</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>ID (латиница)</label><input class="input" id="np-id" placeholder="new-ai-ide" /></div>
              <div class="field"><label>Название</label><input class="input" id="np-name" placeholder="New AI IDE" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Вендор</label><input class="input" id="np-vendor" placeholder="custom" /></div>
              <div class="field"><label>Режим</label><select class="select" id="np-mode"><option value="cli_headless">CLI Headless</option><option value="relay_workbench">IDE Relay Workbench</option></select></div>
            </div>
            <div class="field-row">
              <div class="field"><label>CLI команда</label><input class="input" id="np-cmd" placeholder="mycli" /></div>
              <div class="field"><label>Флаг модели</label><input class="input" id="np-mflag" value="--model" /></div>
            </div>
            <div class="field"><label>Модели (через запятую)</label><input class="input" id="np-models" placeholder="model-v1, model-pro" /></div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-add-provider">Зарегистрировать</button>
          </div>
        </div>
      </div>`;
  }
  if (state.createAiTicketModal) {
    const prepared = state.createAiTicketModal === true ? null : state.createAiTicketModal;
    const fleet = state.dashboard?.summaries?.['fleet-models'] || {};
    const allProviders = [...(fleet.primary || []), ...(fleet.extended || [])];
    const manifests = state.dashboard?.summaries?.['queue-workbenches']?.manifests || [];
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal u-modal-620" role="dialog" aria-modal="true" aria-labelledby="modal-title-create-ai-ticket" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-create-ai-ticket">Поставить новую задачу ИИ-оркестратору</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>ID задачи</label><input class="input mono" id="nt-id" placeholder="V2-T254-MY-FIX" /></div>
              <div class="field"><label>Task ID (карточка)</label><input class="input mono" id="nt-taskid" placeholder="T-254" /></div>
              <div class="field"><label>Репо</label><select class="select" id="nt-repo"><option value="V2">Development folder V.2</option><option value="KB">Knowledge_Base</option></select></div>
            </div>
            <div class="field"><label>Заголовок задачи</label><input class="input" id="nt-title" value="${esc(prepared?.title || '')}" placeholder="Что нужно реализовать или исправить..." /></div>
            <div class="field-row">
              <div class="field"><label>Приоритет</label><select class="select" id="nt-prio"><option value="P0">P0 (Critical)</option><option value="P1" selected>P1 (Standard)</option><option value="P2">P2 (Normal)</option></select></div>
              <div class="field"><label>Risk Profile</label><select class="select" id="nt-risk"><option value="Lite">Lite</option><option value="Standard" selected>Standard</option><option value="Full">Full</option></select></div>
              <div class="field"><label>Манифест</label><input class="input mono" id="nt-manifest" value="${esc(state.selectedManifest || manifests[0] || 'tickets-custom.json')}" /></div>
            </div>
            <div class="field"><label>Зона файлов WriteSet (по одному пути на строку, кроме защищённых CTRL-03)</label><textarea class="input mono" rows="3" id="nt-writeset" placeholder="scripts/lib/MyModule.psm1&#10;tests/my-regressions.ps1&#10;tasks/T-254-my-fix.md"></textarea></div>
            <div class="field"><label>Критерии приёмки / ТЗ для ИИ (по одному пункту на строку)</label><textarea class="input" rows="${prepared ? 10 : 3}" id="nt-acc" placeholder="1. Добавить тест...&#10;2. Реализовать функцию...">${esc(prepared?.packet || '')}</textarea>
              ${prepared ? `<p class="section-sub">SKILLS and RULES · ${prepared.count} инструкций. Проверьте текст перед созданием. Запуск ИИ по умолчанию выключен.</p>` : ''}</div>
            <div class="field"><label>Команда проверки тестов (опционально)</label><input class="input mono" id="nt-testcmd" placeholder="Оставьте пустым для дефолтного прогона" /></div>
            <div class="field-row">
              <label class="inline-actions u-pointer"><input type="checkbox" id="nt-run-now" /> <span>Сразу подготовить воркбенч и запустить ИИ</span></label>
              <select class="select" id="nt-agent">
                <option value="auto">auto (по Scoreboard)</option>
                ${allProviders.map((p) => `<option value="${esc(p.providerId)}">${esc(p.displayName)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-create-ai-ticket">Создать задачу</button>
          </div>
        </div>
      </div>`;
  }
  if (state.newV2TaskModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-new-v2-task" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-new-v2-task">Создать канонический Git-ворктри V2 (df task new)</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>TaskId (T-NNN)</label><input class="input mono" id="vt-id" placeholder="T-254" /></div>
              <div class="field"><label>Slug (kebab-case)</label><input class="input mono" id="vt-slug" placeholder="feature-short-slug" /></div>
            </div>
            <div class="field"><label>Заголовок карточки</label><input class="input" id="vt-title" placeholder="Краткое название задачи" /></div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm" data-action="submit-new-v2-task" data-mode="task_new_dryrun">${dfIcon('search')} Предпросмотр (Dry-Run)</button>
            <button class="btn btn-sm btn-primary" data-action="submit-new-v2-task" data-mode="task_new_create">${dfIcon('sparkles')} Создать .worktrees/T-NNN</button>
          </div>
        </div>
      </div>`;
  }
  if (state.addExtensionModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title-add-extension" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-add-extension">Добавить команду-расширение Папки разработчика</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>ID расширения</label><input class="input" id="ne-id" placeholder="df-my-check" /></div>
              <div class="field"><label>Категория</label><input class="input" id="ne-cat" value="Custom" /></div>
            </div>
            <div class="field"><label>Название кнопки/карточки</label><input class="input" id="ne-title" placeholder="Моя проверка df" /></div>
            <div class="field"><label>Описание</label><input class="input" id="ne-desc" placeholder="Запускает подкоманду df.ps1 с выводом JSON" /></div>
            <div class="field"><label>Аргументы df.ps1 (через пробел)</label><input class="input mono" id="ne-sub" placeholder="pr status -Json" /></div>
            <label class="inline-actions"><input type="checkbox" id="ne-target" /> Подставлять выбранный -ProjectRoot</label>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-add-extension">Добавить в панель</button>
          </div>
        </div>
      </div>`;
  }
  if (state.projectPlanModal) {
    const pp = state.projectPlanModal;
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal u-modal-560" role="dialog" aria-modal="true" aria-labelledby="modal-title-project-plan" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-project-plan">Параметры сроков и бюджета: ${esc(pp.name || pp.projectId)}</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>Начало разработки</label><input class="input" type="date" id="pp-start" value="${esc(pp.startDate || '')}" /></div>
              <div class="field"><label>Плановая дата сдачи (необяз.)</label><input class="input" type="date" id="pp-end" value="${esc(pp.targetEndDate || '')}" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Объём (задач)</label><input class="input" type="number" min="1" id="pp-tasks" value="${esc(pp.plannedTasks ?? 12)}" /></div>
              <div class="field"><label>План трудозатрат (ч)</label><input class="input" type="number" min="1" step="0.5" id="pp-hours" value="${esc(pp.plannedHours ?? 48)}" /></div>
              <div class="field"><label>Часов / раб. день</label><input class="input" type="number" min="1" max="16" step="0.5" id="pp-hpd" value="${esc(pp.hoursPerDay ?? 6)}" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Раб. дней / нед.</label><select class="select" id="pp-wpw"><option value="5" ${Number(pp.workDaysPerWeek) === 5 ? 'selected' : ''}>5 (Пн–Пт)</option><option value="6" ${Number(pp.workDaysPerWeek) === 6 ? 'selected' : ''}>6</option><option value="7" ${Number(pp.workDaysPerWeek) === 7 ? 'selected' : ''}>7</option></select></div>
              <div class="field"><label>Ставка (₽/ч)</label><input class="input" type="number" min="0" id="pp-rate" value="${esc(pp.rateRub ?? 1500)}" /></div>
              <div class="field"><label>Бюджет ИИ ($)</label><input class="input" type="number" min="0" step="10" id="pp-ai" value="${esc(pp.plannedAiUsd ?? 200)}" /></div>
              <div class="field"><label>Резерв риска (%)</label><input class="input" type="number" min="0" max="100" id="pp-risk" value="${esc(pp.riskBufferPct ?? 20)}" /></div>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-project-plan">Сохранить план и пересчитать</button>
          </div>
        </div>
      </div>`;
  }
  if (state.todoImportModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal u-modal-620" role="dialog" aria-modal="true" aria-labelledby="modal-title-todo-import" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-todo-import">Импорт задач из JSON (экспорт DF To-Do)</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body">
            <div class="field">
              <label for="todo-import-json">Вставьте JSON (формат <code>{"lists":[...],"tasks":[...]}</code>)</label>
              <textarea class="input mono" rows="8" id="todo-import-json" placeholder="{ &quot;lists&quot;: [], &quot;tasks&quot;: [...] }"></textarea>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="todo-submit-import">Импортировать</button>
          </div>
        </div>
      </div>`;
  }
  if (state.artifactModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal u-modal-840" role="dialog" aria-modal="true" aria-labelledby="modal-title-artifact" tabindex="-1">
          <div class="modal-head"><strong id="modal-title-artifact">${esc(state.artifactModal.title)}</strong><button class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div>
          <div class="modal-body"><div class="log-viewer">${esc(state.artifactModal.content)}</div></div>
        </div>
      </div>`;
  }
  return '';
}
