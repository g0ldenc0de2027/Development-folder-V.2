# T-197 — Add task_gc_preview and agents_sync_preview to df-mcp (16 tools)

Статус: in_progress

## Зона файлов

- `tasks/T-197-mcp-gc-and-agents-preview.md`
- `scripts/lib/DfMcp.psm1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- `scripts/lib/DfMcp.psm1` предоставляет 16 инструментов Control Plane, включая `task_gc_preview` и `agents_sync_preview` в режиме zero-write `DryRun` через общий subprocess helper `Invoke-McpDfJson`.
- `tests/df-mcp-regressions.ps1` и `tests/df-cli-regressions.ps1` проверяют `16` инструментов, позитивный и fail-closed сценарии.
- Документация (`docs/studio-v3-guide.ru.md`, `docs/studio-v3-guide.en.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`) обновлена и проходит `df-docs-and-gc-regressions.ps1`, `quality-gate-regressions.ps1` и `df doctor -Release`.
