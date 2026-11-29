# T-138 — Чтение при атомарной замене снимка

Статус: in_progress. Исполнитель: Codex.
Основание: BUG-07 аудита Gemini 4 Neon от 2026-11-28.

## Зона файлов

- `scripts/lib/ProjectPeriod.psm1`
- `scripts/project-viewer.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-138-viewer-snapshot-sharing.md`

## Приёмка

- PTR-VIS-005, PTR-VIS-007: читатели истории и доказательств разрешают атомарную замену файла при открытом дескрипторе.
- На Windows замена сохраняет прежнее содержимое для первого дескриптора, новое открытие получает следующий снимок.
- HTTP-регрессии просмотрщика проходят.
- Fault-регрессия атомарно заменяет history-файл после открытия production stream: первый дескриптор читает прежний снимок, следующий — новый; evidence reader обязан сохранять `FileShare.Delete`.
