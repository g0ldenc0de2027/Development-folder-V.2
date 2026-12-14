# T-389 — Fix Control Center telemetry/locks/validation/a11y and ARBITER train/bridge/AST scanner

Статус: in_progress

## Зона файлов

- `tasks/T-389-p2-cc-arbiter-reliability-ux.md`
- `control-center/src/ui/views/analytics-views.mjs`
- `control-center/src/modules/extensions-system.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/modules/projects-factory.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/core/arbiter-bridge.mjs`
- `scripts/lib/DfMcp.psm1`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/verify/red-first-and-mutation.mjs`
- `control-center/test/control-center.test.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `orchestrator/test/review-oracle-and-merge-train.test.mjs`
- `tests/df-mcp-regressions.ps1`

## Приёмка

- `P2-04`: `analytics-views.mjs` uses `usageTotals.allTime` & `estimatedApiCostUsd ?? costUsd`; config writers use atomic `mutateControlConfig`; `normalizeAgentEntry` rejects shell metacharacters; `app_create_ai_ticket(runImmediately)` validates agent ID and write-set collisions; `getViewerPort()` checks multiple summary sources & URL port.
- `P2-05`: `pr-release-gate.mjs` includes `headRefOid` / `baseRefOid`; `styles.css` adds accessible `:focus-visible` indicator.
- `P2-09`: `arbiter-bridge.mjs` & `DfMcp.psm1` set `PRAGMA busy_timeout = 5000` and tolerate v1 telemetry schemas; `computeDerivedTaskStatus` ignores `SUPERSEDED` `merge_train` rows.
- `P2-10`: `scanWeakTestsAst` removes `obj['foo']()` false positive while keeping bracket-skip detection.
