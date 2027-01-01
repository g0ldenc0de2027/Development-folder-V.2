# T-617: Wave R2 — Zero-Debt Closure (Execution-Intent Fail-Closed, CredentialBroker Worker Wiring, PolicyKernel Live Enforcement & Mutation >=75%)

- **Статус**: done
- **Ветка**: `task/T-617-wave-r2-zero-debt-closure`
- **База**: `main @ bc9aa27` (Wave R1 live)
- **Закрываемые IMP**: `IMP-0340` (`DF-F02`), `IMP-0343` (`DF-F05`), `IMP-0347` (`DF-POL1`), `IMP-0349` (`IMM-13`).
- **Закрываемые записи долга (R2)**: 7 записей (`DEBT-020`, `DEBT-021`, `DEBT-022`, `DEBT-023`, `DEBT-027`, `DEBT-028`, `DEBT-042`), `config/remediation-debt-register.json`: `7 -> 0` (`maxEntries: 0`, `entries: []`).

## Цель
1. `IMP-0340` / `DEBT-020..023` (`execution-intent-store.mjs`, `spec-gate-security.mjs`, `queue-workbenches.mjs`): убрать синтетический `T-PROBE` и fail-open `NOT_INITIALIZED -> ok: true`; подключить `runExecutionIntentAdmission`, `sanitizeSessionName` и `sanitizeFindingId` в живой путь `app_ticket_action` (`action: 'run'`).
2. `IMP-0349` / `DEBT-042` (`execution-intent-store.mjs`, `t611-execution-intent-and-broker.test.mjs`): довести targeted mutation kill rate `>= 75%` (6/6 критичных владельцев состояния без waiver).
3. `IMP-0343` / `DEBT-027` (`process-runner.mjs`, `job-object.mjs`, `canary.mjs`): встроить живой `CredentialBroker` в `runSandboxedCommand` (scrub чувствительных env-переменных, `__DF_LEASE_*__` плейсхолдеры, редактирование `stdout`/`stderr`/логов, отзыв lease в `finally`).
4. `IMP-0347` / `DEBT-028` (`engine-factory.mjs`, `registry.mjs`): инициализировать `PolicyKernel` (`emergencyState`, `policySubject`, `approvalStore`, `projectId`) в `createControlCenterContext` и обеспечить fail-closed проверку и single-use approval при `confirmAction: true`.

## Зона файлов
- `config/remediation-debt-register.json`
- `control-center/package.json`
- `control-center/src/core/execution-intent-store.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/server/engine-factory.mjs`
- `control-center/test/t611-execution-intent-and-broker.test.mjs`
- `control-center/test/t613-zero-recurrence-phase1-barriers.test.mjs`
- `control-center/test/t617-wave-r2-zero-debt.test.mjs`
- `orchestrator/src/runtime/canary.mjs`
- `orchestrator/src/runtime/job-object.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `orchestrator/test/t617-broker-worker-wiring.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-617-wave-r2-zero-debt-closure.md`
