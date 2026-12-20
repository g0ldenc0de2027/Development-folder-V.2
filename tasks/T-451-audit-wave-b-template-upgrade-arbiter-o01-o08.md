# T-451 — Audit A3 Remediation Wave B: Template Upgrade Atomicity (`R04`–`R05`) & ARBITER Ledger Integrity (`O01`–`O08`)

Статус: in_progress

## Зона файлов

- `tasks/T-451-audit-wave-b-template-upgrade-arbiter-o01-o08.md`
- `tasks/INDEX.md`
- `scripts/lib/TemplateUpgrade.ps1`
- `tests/df-template-feedback-regressions.ps1`
- `orchestrator/src/ledger/state-machine-helpers.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `orchestrator/src/ledger/budget-tx.mjs`
- `orchestrator/src/ledger/telemetry-store.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/schema.mjs`
- `orchestrator/src/ledger/diagnostics.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/test/audit-a3-wave-b-regressions.test.mjs`
- `orchestrator/test/diagnostics.test.mjs`

## Приёмка

- **R04 (P1):** Журналируемое атомарное обновление и откат шаблона с мгновенной компенсацией при частичном сбое (блокировке файла), восстановлением по `upgrade-journal.json` перед повтором и проверкой цепочки происхождения (`targetOriginSha256` / `lastUpgradeBackupId`) при откате.
- **R05 (P2):** `Get-TfUpdatePlan` и `Invoke-DfTemplateUpgrade` честно возвращают `manual_resolution_required` при наличии `removeConflicts` (никогда не маскируя их под `up_to_date`), сохраняя fail-closed для `-PruneRemoved`.
- **O01 (P1):** Постоянный учёт незавершённых внешних эффектов (`dispatch_outbox.effect_axis = 'INDETERMINATE'`) вне жизненного цикла редакции; `openRevision` не снимает запрет повторного `dispatchTaskWithPermit` / `leaseTask`.
- **O02 (P1):** Поздний `completeRun` после отмены/остановки (`CANCELLED`/`STOPPED`/повышенный `cancel_epoch`) не воскрешает задачу, записывает поздний расход и телеметрию отдельно с `lateAfterCancel = true, taskMutated = false, acceptedOutcome = false`.
- **O03 (P1):** Единый предикат `evaluateReviewValidity` (с проверкой `revision_no` и `spec_epoch`) применяется в `recordReview`, `transitionTask(-> TRAIN_QUEUED)` и `computeDerivedTaskStatus`.
- **O04 (P1):** `assertScopedBudgetCapInTx` всегда учитывает неизменяемый `settled_usd` по всем состояниям резерва и всем `spec_epoch` для лимитов задачи и волны.
- **O05 (P1):** `resolveEffectReadBack` отделяет установление эффекта от закрытия стоимости (уже `SETTLED` резервы с известной ценой `$0` или `$1.25` не падают с `ERR_RESERVATION_ALREADY_SETTLED`), строго проверяет `taskId` / `runId` / `outboxId` и закрывает долг однократно.
- **O06 (P1):** Поздний `settleReservationInTx(actualUsd)` транзакционно синхронизирует `project_budgets`, `waves.spent_usd`, `runs.cost_usd_actual` и `model_telemetry_stats.cost_usd_total` (идемпотентно при повторах); явный порог здоровья `DEFAULT_TIMEOUT_RED_THRESHOLD = 1`.
- **O07 (P2):** `completeRun` проверяет нормализованный payload при повторе `eventId` (`ERR_IDEMPOTENCY_CONFLICT`), отклоняет `acceptedOutcome = true` для `FAILED`/`KILLED`/`UNKNOWN_PROCESS`; `setProjectBudget` поддерживает частичное обновление без сброса `maxConcurrentRuns` и выставляет `overBudget`.
- **O08 (P2):** `df orch reconcile` передаёт `lastBootUpTimeUtc` и `defaultVerifyPidStartTime` для обнаружения подмены PID; `diagnostics.mjs` проверяет `SCHEMA_VERSION`, обязательные таблицы ARBITER и минимальный read-probe в полном и `--fast` режимах.
- Все файлы строго `< 1500` LOC (`state-machine.mjs` сокращён переносом `resolveEffectReadBack` в `state-machine-lifecycle.mjs`).
