# T-477 — Keep design previews read-only and separate input from CLI options

Статус: in_progress

## Зона файлов

- `control-center/design-system/synthesizer.mjs`
- `scripts/lib/DesignEngine.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `tests/design-preview-contract.ps1`
- `tests/df-mcp-regressions.ps1`
- `tasks/T-477-design-preview.md`

## Приёмка

- MCP-01. Отделить параметры предпросмотра от данных, сохранить существующие команды CLI и штатный журнал MCP.
- В изолированной копии сравнить дерево проекта, реестр и метаданные при успешном синтезе, компиляции и отказах. Аудит вынесен за пределы проекта.
- Проверить `pwsh -NoProfile -File tests/df-mcp-regressions.ps1`, `pwsh -NoProfile -File tests/df-design-regressions.ps1`, `npm --prefix control-center run verify`.
