# T-173 — Движок БЗ 2.0 на SQLite FTS5, Temporal, Graph, ACL и Mental Models

Статус: in_progress
Источник: Вариант 2 / V3 Фаза 2 (Dual-KB 2.0 по архитектуре SQLite FTS5 + Temporal + Graph + Mental Models).

## Зона файлов

- `.gitignore`
- `scripts/lib/KbIndex.psm1`
- `scripts/df.ps1`
- `tests/kb2-regressions.ps1`
- `tasks/T-173-v3-kb2-sqlite-engine.md`

## Приёмка

- Создан модуль `scripts/lib/KbIndex.psm1` без внешних бинарных зависимостей (через нативный системный `winsqlite3.dll` с `ENABLE_FTS5`): реализует `Build-KbIndex` (совместимость со Schema 1 и Schema 2 `catalog.json`, атомарная пересборка через staging-файл и WAL), `Search-KbIndex` (Default-Deny ACL до ранжирования и `LIMIT`, темпоральный срез `valid_from/valid_until`, BM25 + Temporal + Graph 1–2 hop слияние RRF `k=60`, `MaxOutputBytes` и provenance receipt), `Get-KbGraphWalk`, `Build-KbMentalModel` (детерминированная сводка <= 2048 Б и детект `stale` по `derivedFrom`) и `Invoke-KbAcceptDraft` (перевод черновика из `data/knowledge/inbox/` в канон Schema 2 с цепочкой `supersedes`/`supersededBy`).
- Производный индекс `.index/` добавлен в `.gitignore`.
- Команды `df kb index`, `df kb recall`, `df kb graph`, `df kb reflect` и `df kb accept` интегрированы в `scripts/df.ps1` при сохранении обратной совместимости `df kb check|search|get|context|capture|doctor`.
- Регрессионные наборы `tests/kb2-regressions.ps1` (включая сквозной сценарий «Лимонад-42», негативный cross-project ACL, 2-hop граф, ментальные модели и реальный корпус V2), `tests/df-cli-regressions.ps1`, `tests/kb-regressions.ps1` и `tests/quality-gate-regressions.ps1` пройдены локально и в CI.
