# T-594 — P0 Security, ARBITER Core & Reliability Remediation (Wave E0)

- **Статус**: in_progress
- **Ветка**: `task/T-594-p0-security-arbiter-core-fixes`
- **Цель**: Закрыть подтверждённые P0/P1 дефекты аудита A3 (2026-12-30) в `orchestrator/` и `control-center/`, включая `AP-004` полную редакцию PEM, привязку `runId` и `x-df-proxy-auth`, защиту `state-machine`/`context-compiler`/`refinery`/`conformance-runner`/`cr-engine`, починку таймаута `runGitRead`, `agy-acp-policy`, `cleanChildEnv`, `llm-circuit-breaker`, `sqlite-wal-valve`, `usage-receipts`, `auto-calibrate-telemetry`/`token-craft-telemetry`, `DF-SEC-55` в `ai-dialog.mjs`, плюс постоянные антирегрессионные гейты `DF-SEC-45` и Unlisted-Test Gate.

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/agy-acp-policy.mjs`
- `control-center/src/core/audit-harvester.mjs`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/src/core/llm-circuit-breaker.mjs`
- `control-center/src/core/sqlite-wal-valve.mjs`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/usage-receipts.mjs`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/test/t594-security-core-fixes.test.mjs`
- `orchestrator/src/adapters/conformance-runner.mjs`
- `orchestrator/src/adapters/credential-broker.mjs`
- `orchestrator/src/context/context-compiler.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/merge-train/refinery.mjs`
- `orchestrator/src/scheduler/cr-engine.mjs`
- `orchestrator/test/adapters-and-broker.test.mjs`
- `orchestrator/test/t594-arbiter-p0-remediation.test.mjs`
- `tasks/T-594-p0-security-arbiter-core-fixes.md`

## Проверка

- `npm --prefix orchestrator test`
- `npm --prefix control-center run ds:generate && npm --prefix control-center run verify`
- `node --test control-center/test/t594-security-core-fixes.test.mjs`
- `node --test orchestrator/test/t594-arbiter-p0-remediation.test.mjs`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
