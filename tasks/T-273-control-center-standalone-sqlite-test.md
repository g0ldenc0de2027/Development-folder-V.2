# T-273 — Автономная SQLite-фикстура в тестах DF Control Center для standalone-установки плагина

Статус: done

## Цель

Исключить зависимость `control-center/test/control-center.test.mjs` от относительного пути `../orchestrator/src/ledger/state-machine.mjs`: `scripts/install-control-center.ps1` копирует в staging-каталог плагина только `control-center/`, поэтому тест `T-272` должен инициализировать тестовый ARBITER `.work/arbiter/runtime.sqlite` напрямую через встроенный `node:sqlite` (`DatabaseSync`).

## Зона файлов

- `control-center/test/control-center.test.mjs`
- `CHANGELOG.md`
- `tasks/T-273-control-center-standalone-sqlite-test.md`
- `tasks/INDEX.md`

## Приёмка

- В `control-center/test/control-center.test.mjs` отсутствует импорт `../orchestrator/...`; тестовая БД `.work/arbiter/runtime.sqlite` создаётся автономно через встроенный `node:sqlite`.
- Автономная проверка скопированного в отдельный временный каталог `control-center/` (без соседнего `orchestrator/`) и стандартный `npm run build && npm test` проходят `16/16`.
- Полный `quality-gate.ps1` и облачный GitHub Actions CI проходят без ошибок.
