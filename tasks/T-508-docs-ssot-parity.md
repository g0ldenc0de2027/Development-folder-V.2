# T-508: Docs SSOT Parity (MCP 41, KB 32, Node >= 22.13.0)

| Поле | Значение |
|---|---|
| Статус | done |
| Исполнитель | Lead (Antigravity) + MiMo (initial draft on README.md) |
| База | `main` |

## Цель
Синхронизировать устаревшие счётчики в документации (`README.md`, `docs/*`, `spec/*`) с живыми источниками истины (`config/capability-map.json`, `knowledge/catalog.json`, `control-center/package.json`) и добавить автоматический регрессионный замок `DOCS-SSOT` в `tests/df-docs-and-gc-regressions.ps1`.

## Зона файлов
- `README.md`
- `docs/handoff.md`
- `docs/roadmap.md`
- `docs/development.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tests/df-docs-and-gc-regressions.ps1`
- `tasks/T-508-docs-ssot-parity.md`

## Изменения
- Обновлены актуальные упоминания количества инструментов `df-mcp` (`34` → `41`: `30` базовых + `4` `orch_*` + `7` `design_*`), с сохранением исторических пометок там, где они датированы (`roadmap.md:41`, `СОСТОЯНИЕ.md:121`).
- Обновлены актуальные счётчики принятых локальных записей Dual-KB (`31` → `32`).
- Обновлена минимальная версия Node для `control-center/` в `docs/development.md` (`>= 20.0.0` → `>= 22.13.0`).
- Исправлен устаревший якорь `config/capability-map.json#L18` → `#L38` в RU/EN руководствах.
- Добавлены автоматические проверки `DOCS-SSOT` в `tests/df-docs-and-gc-regressions.ps1`.

## Проверка
- `pwsh -NoProfile -File tests/df-docs-and-gc-regressions.ps1`
- `pwsh -NoProfile -File scripts/verify-tracked-eol.ps1`
