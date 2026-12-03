# T-193 — Expand df-mcp to 14 tools with profiles_catalog and project_scaffold_preview

Статус: in_progress

## Зона файлов

- `tasks/T-193-mcp-factory-and-profiles-tools.md`
- `scripts/lib/DfMcp.psm1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- В `scripts/lib/DfMcp.psm1` сервер `df-mcp` расширен с 12 до 14 инструментов: добавлены `profiles_catalog` (каталог стеков, тиров C1–C3 и NDA-уровней) и `project_scaffold_preview` (безопасный dry-run предпросмотр `df new` без записи на диск и без утечки хостовых путей).
- `tests/df-mcp-regressions.ps1` и `tests/df-cli-regressions.ps1` проверяют 14 инструментов, оба новых инструмента и fail-closed отказы невалидных параметров.
- Документация (`docs/studio-v3-guide.ru.md`, `docs/studio-v3-guide.en.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`) синхронизирована, все проверки зелёные.
