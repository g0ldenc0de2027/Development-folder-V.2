# T-224 — Project Factory SDD Risk Profiles, Walking Skeleton, OpenAPI RFC9457 & Nested AGENTS Sync

Статус: in_progress

## Зона файлов

- `tasks/T-224-factory-sdd-and-nested-agents.md`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-mcp-regressions.ps1`

## TaskPacket

- **req_id:** FR-224
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 60
- **max_retries:** 2
- **budget_usd:** 5.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- `ProjectFactory.psm1` поддерживает параметр `-RiskProfile Lite|Standard|Full` (по умолчанию `Standard`) и генерирует SDD-контур (`spec/spec.md` под `Invoke-DfSpecLint -Strict`, `plan/lifecycle-state.json`, `spec/acceptance/*.feature`, `plan/traceability.csv`, `intake/protocol.md`, `intake/assumptions.md`, `spec/cr/README.md`, `docs/constitution.md`, `docs/adr/0001-stack-selection.md`, `contracts/openapi.yaml` c RFC 9457, а для `Full` — `plan/risks.md`, `design/ux-states.md`, `runbooks/deploy.md`, `incidents.md`, `backup-restore.md`), плюс шаг Walking Skeleton в `.github/workflows/ci.yml` и `## TaskPacket` в `tasks/T-001-bootstrap.md`.
- `df new -RiskProfile` и `project_scaffold_preview` (`riskProfile`) проброшены через CLI и MCP.
- `Invoke-DfAgentsSync` в `DfMcp.psm1` обнаруживает вложенные `**/AGENTS.md` и проверяет бюджет `<= 200` строк (`agentsLineCount`, `within200LineBudget`, `nestedAgents`).
- Расширены `tests/df-factory-regressions.ps1` и `tests/df-mcp-regressions.ps1`, пройдены все регрессии, `quality-gate-regressions.ps1` и `df doctor -Release`.
