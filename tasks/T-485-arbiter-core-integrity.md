# T-485 — Harden ARBITER state machine, budget/telemetry, and merge-train guards (O01-O08, ARB-01, ARB-P2-1)

Статус: in_progress

## Зона файлов

- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `orchestrator/src/ledger/state-machine-helpers.mjs`
- `orchestrator/src/ledger/budget-tx.mjs`
- `orchestrator/src/merge-train/refinery.mjs`
- `orchestrator/src/review/cross-review-engine.mjs`
- `orchestrator/test/audit-t485-arbiter.test.mjs`
- `orchestrator/test/audit-a3-wave-b-regressions.test.mjs`
- `orchestrator/test/permits-and-recovery.test.mjs`
- `tasks/T-485-arbiter-core-integrity.md`

## Приёмка

- O01: `openRevision` на активном `STARTING`/`RUNNING`/`PAUSED` запуске с `dispatch_outbox.effect_axis IN ('POSSIBLE', 'INDETERMINATE')` переводит outbox в `INDETERMINATE`, сохраняет `RECONCILING` assignment и неразрешённую бронь `UNRESOLVED` до `invalidateReservationsOnSpecEpochChange`, блокируя слепой повторный `dispatchTaskWithPermit` и `leaseTask` (`ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY`) до `resolveEffectReadBack`.
- O02 + O04: точный повтор позднего `completeRun(acceptedOutcome: true)` с тем же `eventId` на `CANCELLED` задаче возвращает `duplicate: true`; второй поздний `completeRun` с новым `eventId` не удваивает `waves.spent_usd` и возвращает `409 ERR_RUN_ALREADY_SETTLED`; `interruptRun` оставляет assignment в `RECONCILING`; `computeDerivedTaskStatus` для `CANCELLED` возвращает `derivedState: 'CANCELLED', driftDetected: false`; `settleReservationInTx` идемпотентна при том же `actualUsd` и отклоняет конфликтующий повтор (`409 ERR_RESERVATION_ALREADY_SETTLED`).
- O03: `transitionTask` для всех пост-ревью состояний (`TRAIN_QUEUED`, `READY_FOR_OWNER`, `MERGED`) проверяет `evaluateReviewValidity` на целевом `head_sha` (`headSha ?? task.head_sha`) до записи в БД и отклоняет невалидный/несовпадающий `headSha` (`ERR_REVIEW_REQUIRED_FOR_TRAIN`).
- O05: `resolveEffectReadBack` отклоняет терминальные задачи (`CANCELLED`/`MERGED` -> `409 ERR_TERMINAL_TASK`) и активные запуски (`STARTING`/`RUNNING` -> `409 ERR_RUN_STILL_ACTIVE`).
- O06: `interruptRun`, `markExternalEffectTimeout` и `reconcileOnBoot` записывают телеметрию в `model_telemetry_stats` (с защитой от двойной записи на один `runId`).
- O07: `completeRun` отклоняет `acceptedOutcome: true` для любого `outcome !== 'SUCCEEDED'` (`400 ERR_INVALID_ACCEPTED_OUTCOME`); `setProjectBudget` отклоняет `null`, нечисловые и нецелые/вне диапазона `[1, 64]` значения для `approvedCapUsd` и `maxConcurrentRuns` (`400`).
- O08: `defaultVerifyPidStartTime` ужесточает допуск PID reuse до `2000ms` и fail-closed возвращает `false` при недоступном времени старта живого PID; `boot-local` не отключает проверку `restartedAfterPid` и времени старта PID.
- ARB-01: `inspectPullRequestAntiToctou` канонизирует пути через `path.posix.normalize` (Windows `\` -> `/`, удаление ведущих `/` и `./`, сворачивание `src/../rules/RULES.md` -> `rules/RULES.md`) до проверки `protectedPrefixes`, и отклоняет выход `..` за пределы корня (`400 ERR_PR_UNSAFE_PATH`).
- ARB-P2-1: `cross-review-engine.mjs` нормализует `vendorFamily`, `providerId`, `binaryId` через `.trim().toLowerCase()` до сравнения.
- Проверка: `node --test "orchestrator/test/*.test.mjs"` (включая новый `orchestrator/test/audit-t485-arbiter.test.mjs`) без регрессий; `git ls-files --eol` без `w/mixed`; `df.ps1 task scope` и `task-worktree-audit.ps1` = PASS.
