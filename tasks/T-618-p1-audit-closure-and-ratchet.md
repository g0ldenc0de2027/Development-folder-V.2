# T-618 — P1 Audit Closure (IMP-0344/0345/0346/0349/0351) & Shelfware Ratchet Lock

Статус: done

## Зона файлов

- `config/shelfware-baseline.json`
- `config/remediation-debt-register.json`
- `scripts/validate-post-task.mjs`
- `scripts/lib/StudioWorkflow.psm1`
- `tests/df-workflow-checks.ps1`
- `orchestrator/src/ledger/orch-contracts.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/core/adapters/ide-providers.mjs`
- `control-center/src/core/adapters/cli-providers.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/execution-intent-store.mjs`
- `control-center/src/core/finops-governance.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/scripts/improvement-journal-cli.mjs`
- `control-center/package.json`
- `control-center/test/fleet-multiaccount-telemetry.test.mjs`
- `control-center/test/t575-legacy-mining-upgrades.test.mjs`
- `control-center/test/t618-p1-audit-closure.test.mjs`
- `tasks/T-618-p1-audit-closure-and-ratchet.md`
- `tasks/INDEX.md`

## TaskPacket

- **req_id:** IMP-0344, IMP-0345, IMP-0346, IMP-0349, IMP-0351
- **mode:** pair
- **max_steps:** 80
- **max_retries:** 2
- **budget_usd:** 5.0
- **generator_model:** gemini-helium-high
- **evaluator_model:** gpt-6.3-astra
- **skip_style:** true

## Приёмка

- `scripts/validate-post-task.mjs` enforces full nested `contracts/post-task.v1.schema.json` validation via `scripts/lib/json-schema-lite.mjs` with zero drift from AJV Draft 2020-12 (`IMP-0344`).
- `Get-DfTaskPacket` emits `contract` (`orch.task.v1`), `completeRun` emits `orchResult` (`orch.result.v1`), and `recordReview` emits `orchReview` (`orch.review.v1`), verified by AJV Draft 2020-12 and `tests/df-workflow-checks.ps1` (`IMP-0345`).
- `get_control_center_status` reports `Open PRs: not fetched (includeExternalPrs=false)` when `fetchState === 'NOT_FETCHED'`; UI initial/bootstrap reads pass `useCache: true`; Qoder status & Grok CLI probes cache results with bounded timeouts and parallel cold miss; Xiaomi MiMo telemetry uses filtered SQLite JSON1 projection (`IMP-0346`).
- `execution-intent-store.mjs` uses `execution_evidence_meta` for crash-safe dual-rename recovery and clean concurrent initial bootstrap while still failing closed on post-publish deletions and tampering (`IMP-0349`).
- `estimatePreRunCostAndQuota` fails closed with `UNPRICED_MODEL` when budgeted; `app_estimate_project_effort` refreshes stale/missing snapshots; `buildFleetAnalytics` avoids session+ARBITER double-counting and keeps `costPerFirstPassSuccessUsd` scope-consistent (`IMP-0351`).
- Shelfware ratchet lowered from `27` to `26` in both `config/shelfware-baseline.json` and `config/remediation-debt-register.json`.
- `control-center/scripts/improvement-journal-cli.mjs` exposes `record-fix-outcome` CLI subcommand.
- Full test suites, `ds:check`, `ds:audit` (PREMIUM 10/10), `df-defect-immunity`, `verify-targeted-mutation`, `verify-no-shelfware`, `verify-test-oracles`, and `verify-diff-checkwash` all pass.
