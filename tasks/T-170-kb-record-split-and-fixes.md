# T-170 — Разбиение крупных записей БЗ и исправление дефектов записей (`A30-P2-14`)

Статус: in_progress
Источник: волна `W2-B` / Вариант 1 (`A30-P2-14`).

## Зона файлов

- `knowledge/catalog.json`
- `knowledge/records/agent-coordination-research.md`
- `knowledge/records/agent-coordination-solutions.md`
- `knowledge/records/agent-memory-sync-synthesis.md`
- `knowledge/records/agent-memory-sync-patterns.md`
- `knowledge/records/agent-memory-bridge-execution.md`
- `knowledge/records/project-map.md`
- `tasks/T-170-kb-record-split-and-fixes.md`

## Приёмка

- Крупные записи `agent-coordination-research.md` и `agent-memory-sync-synthesis.md` разделены на части ≤ 55 КБ (`agent-coordination-solutions.md`, `agent-memory-sync-patterns.md`) с сохранением содержания и источников; каждая запись открывается командой `kb.ps1 context -Id <id>` в пределах дефолтного лимита 128 KiB.
- Исправлены битые обратные кавычки в `agent-memory-bridge-execution.md`, 4-колоночная строка таблицы в `agent-memory-sync-synthesis.md` и устаревшее описание в `project-map.md`.
- `knowledge/catalog.json` обновлён с точными SHA-256 и проходит `kb.ps1 check`, `tests/kb-regressions.ps1` и `tests/quality-gate-regressions.ps1`.
