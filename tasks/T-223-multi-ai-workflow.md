# T-223 — Multi-AI TaskPacket, OWASP ASI01-ASI10 Safety Controls, Test-Oracle Audit & P1-P12 Catalog

Статус: in_progress

## Зона файлов

- `tasks/T-223-multi-ai-workflow.md`
- `config/process-workflows.json`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/project-viewer-regressions.ps1`

## TaskPacket

- **req_id:** FR-223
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

- Создан машиночитаемый каталог `config/process-workflows.json` (12 процедур `P1–P12`, 3-этапный конвейер `Planner -> Generator -> Evaluator`, 8 контролей `CTRL-01..CTRL-08` по OWASP Agentic Top 10 `ASI01–ASI10`).
- Реализован модуль `scripts/lib/StudioWorkflow.psm1` (`Get-DfProcessCatalog`, `Get-DfTaskPacket`, `Invoke-DfTestOracleAudit`, `Get-DfAgenticSbom`) с детерминированной проверкой границ файлов, `max_retries`, `cross-AI` (`generator != evaluator`), NDA-политики провайдеров, prompt-injection сигналов, anti-cheat проверки оракула тестов и инвентаризацией ИИ-активов.
- Подключены команды `df task packet`, `df gate -Oracle`, `df gate -AgenticSbom` (сохранено 15 верхнеуровневых команд `df help`) и 3 MCP-инструмента (`task_packet_preview`, `test_oracle_audit`, `agentic_sbom`, итого 26 MCP-инструментов).
- Создан набор `tests/df-workflow-checks.ps1`, обновлён `tests/project-viewer-regressions.ps1` (`26 MCP tools`) и пройдены все регрессии и `df doctor -Release`.
