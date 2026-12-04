# T-233 — Capability Registry, MCP Tool Catalog Pinning, HIGH_TRUST_CHANGE, and 5-value gate checks

Статус: done

## Зона файлов

- `tasks/T-233-capability-registry-mcp-pin-and-safeguards.md`
- `config/agent-capabilities.json`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/verify-pr-merge-result.ps1`
- `scripts/df.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/pr-merge-result-regressions.ps1`

## TaskPacket

- **req_id:** FR-233
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 60
- **max_retries:** 2
- **max_rework:** 2
- **wall_clock_min:** 45
- **budget_usd:** 5.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- Создан машиночитаемый реестр `config/agent-capabilities.json` с политикой `UNKNOWN/SKIPPED -> NOT_ROUTABLE` и без silent fallback.
- В `scripts/lib/StudioWorkflow.psm1` реализованы и экспортированы `Get-DfCapabilityRegistry`, `Resolve-DfAdapterRoute` (6-шаговый fail-closed фильтр), `Test-DfHighTrustChange` (`no-App ADR-03`) и `Test-DfGateChecksAggregate` (блокировка `skipped/neutral/NOT_COVERED` в required checks), а `Get-DfAgenticSbom` дополнен `capabilityRegistry`.
- В `scripts/lib/DfMcp.psm1` реализованы `Get-McpToolCatalogPin` и `Test-McpToolCatalogPin` (SHA-256 pinning каталога MCP против rug pull) и проверка `ExpectedCatalogSha256` в `Invoke-McpToolCall`.
- В `scripts/verify-pr-merge-result.ps1` добавлен `-ChecksJsonPath` с блокировкой `skipped/neutral/SKIP/NOT_COVERED` required checks, а в `scripts/df.ps1` — режимы `df gate -Capabilities`, `df gate -HighTrust` и обогащение `df pr safeguards`.
- Все регрессии (`df-workflow-checks.ps1`, `df-mcp-regressions.ps1`, `pr-merge-result-regressions.ps1`, `df-cli-regressions.ps1`) и аудит области/worktree проходят без ошибок.
