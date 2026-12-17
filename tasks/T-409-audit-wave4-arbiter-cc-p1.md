# T-409 — Audit Wave 4: Orchestrator & Control Center P1/P2 Hardening (R03–R08, NEW-09..NEW-11, NEW-14)

Статус: in_progress

## Зона файлов

- `tasks/T-409-audit-wave4-arbiter-cc-p1.md`
- `tasks/INDEX.md`
- `orchestrator/src/ledger/budget-tx.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/verify/sealed-vault.mjs`
- `orchestrator/test/review-oracle-and-merge-train.test.mjs`
- `orchestrator/test/audit-wave4-regressions.test.mjs`
- `control-center/package.json`
- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/todo-store.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`

## Приёмка

- `R03`: `reserveBudgetInTx` проверяет не только проектный лимит `approved_cap_usd`, но и wave/task `budget_cap_usd` в SQLite и отклоняет превышение с `ERR_WAVE_BUDGET_CAP_EXCEEDED` / `ERR_TASK_BUDGET_CAP_EXCEEDED`.
- `R04`: `recordIncrementalSpend` проверяет payload при совпадении `spendEventId` (`ERR_SPEND_EVENT_CONFLICT`), а `dispatchTaskWithPermit` при повторе `operationKey` сверяет `taskId`, `permitId` и `cardHash` (`ERR_OPERATION_KEY_CONFLICT` / `ERR_OPERATION_KEY_CARD_MISMATCH`).
- `R05 / R06`: `completeRun` / `settleReservationInTx` и `recordIncrementalSpend` строго валидируют числовые суммы (`NaN`, строки, bool -> `400 ERR_INVALID_COST_USD`), оставляя `null`/`undefined` в `UNRESOLVED`, и инкрементируют `accepted_outcomes` не более одного раза на `reservationId`.
- `R07`: `dispatchTaskWithPermit` и `cli.mjs reconcile` используют единый `computeCurrentBootId()` без hardcoded `'boot-local'` (с обратной совместимостью при `reconcileOnBoot`).
- `R08`: `evaluateL2SecurityAndL3Ui` требует непустой `syftSbom` (`components`/`artifacts`) и явные `trivyFindings`/`playwrightWcagViolations` + integer `themesChecked >= 18`/`localesChecked >= 10` (иначе fail-closed `NOT_RUN` и `releaseAllowed: false`).
- `NEW-09 / NEW-10 / NEW-11`: `cache-engine.mjs` сериализует файловые мутации межпроцессным lockfile, возвращает извлечённые ISO/UUID значения в `dynamicTail` (`extractedMarkers`), и различает `tokens: 0` и `tokens: null`/`undefined` в `LocalCasCache`.
- `NEW-14`: `todo-store.mjs importJson` отклоняет переполнение `lists`/`steps` (>100) с кодами `TODO_IMPORT_TOO_MANY_LISTS` / `TODO_IMPORT_TOO_MANY_STEPS` вместо молчаливого усечения и отчитывается о `orphanedListRefs`.
- `orchestrator` и `control-center` тесты, а также полный `scripts/quality-gate.ps1` проходят со статусом PASS.
