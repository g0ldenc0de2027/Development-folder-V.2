# T-383 — Добавить в план и черновик ТЗ эпик Cross-IDE Episodic Memory & Smart Handoff

Статус: in_progress

## Зона файлов

- `docs/roadmap.md`
- `spec/cross-ide-memory.md`
- `tasks/T-383-cross-ide-memory-plan.md`

## Приёмка

- Добавить `Этап 7 — Cross-IDE Episodic Memory & Smart Handoff (DRAFT / PLANNED)` в `docs/roadmap.md` с волнами `M1`–`M3` и ссылкой на `spec/cross-ide-memory.md`, не меняя разделы `Этап 0`–`Этап 6`.
- Оформить черновик спецификации `spec/cross-ide-memory.md` в статусе `DRAFT / NOT READY` с требованиями `CEM-001`..`CEM-010`, красными линиями (без `app.asar`/CDP-патчинга IDE и без 3-го демона/MCP-сервера), гейтом входа и provenance доноров по Правилу 19.
- Уточнить приоритет ручного брифа между двумя IDE, границы проекта и приватности, бюджет пакета, проверку источников и измеримый парный пилот. Поиск и дополнительные возможности не являются условиями первого переноса.
- Проверить чистоту приватности, окончаний строк (`LF`), `verify-task-scope.ps1` и регрессии `quality-gate-regressions.ps1`.

## Граница

Только планирование и черновик спецификации (`DRAFT / NOT READY`). Код рантайма, схема БД, CLI, MCP-каталог, `spec/СОСТОЯНИЕ.md` и `config/capability-map.json` не изменяются.
