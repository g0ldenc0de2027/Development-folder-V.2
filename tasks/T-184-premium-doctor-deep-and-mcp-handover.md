# T-184 — Add df doctor -Deep 7-subsystem diagnostics, handover_preview MCP tool, and unify v3.6 version

Статус: done

## Зона файлов

- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tasks/T-184-premium-doctor-deep-and-mcp-handover.md`

## Приёмка

- В `scripts/lib/DfMcp.psm1` добавлен 10-й инструмент `handover_preview` (zero-write сухой расчёт сдачи с фильтром секретов и ограниченным манифестом) поверх `ProjectHandover.psm1`.
- В `scripts/df.ps1` версия CLI унифицирована с сервером MCP (`1.0.0-v3.6`), добавлен флаг `df doctor -Deep` (7 подсистем: `runtime`, `worktreeAudit`, `kbDoctor`, `kbCheck`, `mcpSmoke`, `depsAudit`, `agentsSync`) и табличный человекочитаемый форматер вывода.
- `tests/df-mcp-regressions.ps1`, `tests/df-cli-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1` и `tests/quality-gate-regressions.ps1` проходят с кодом `0`.
