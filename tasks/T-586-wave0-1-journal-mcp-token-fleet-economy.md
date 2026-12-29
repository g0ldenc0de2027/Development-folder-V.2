# T-586 — Wave 0 + Wave 1: Journal Attribution, Progressive MCP, Usage Receipts & LLM Circuit Breaker

- **Статус**: done
- **Ветка**: `task/T-586-wave0-1-journal-mcp-token-fleet-economy`
- **Цель**: Закрыть постоянный авто-роутинг `project_id` в Журнале улучшений (`Wave 0`) и внедрить экономию контекста, честный учёт токенов и защиту 7-AI флота (`Wave 1`: `DF-TOK-08/11/12/13`, `DF-REL-25/26`, `IMP-0207`, `IMP-0210`, `IMP-0211`, `IMP-0234`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/cross-ide-handoff.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/improvement-journal-logic.mjs`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/llm-circuit-breaker.mjs`
- `control-center/src/core/mcp-economy.mjs`
- `control-center/src/core/token-watch.mjs`
- `control-center/src/core/usage-receipts.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/test/t586-wave0-1-economy.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-586-wave0-1-journal-mcp-token-fleet-economy.md`

## Проверка

- `npm --prefix control-center run ds:generate && npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit`
- `npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix desktop test && pwsh -NoProfile -File tests/desktop-installer-checks.ps1`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-guard-reachability.mjs`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
