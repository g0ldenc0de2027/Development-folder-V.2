# T-394 — Split control-center/src/core/adapters.mjs monolith into cohesive provider modules

Статус: in_progress

## Зона файлов

- `control-center/src/core/adapters.mjs`
- `control-center/src/core/adapters/shared.mjs`
- `control-center/src/core/adapters/primary-providers.mjs`
- `control-center/src/core/adapters/ide-providers.mjs`
- `control-center/src/core/adapters/cli-providers.mjs`
- `tasks/T-394-p3-modularize-cc-adapters.md`

## Приёмка

- `control-center/src/core/adapters.mjs` сокращён до тонкого barrel/оркестратора (`probeDeclarativeProvider`, `discoverExtendedAndCustomProviders`, `discoverAllAdapters`, `computeProviderHealth`) с сохранением 100% прежних экспортов (`isLoopbackAddress` и все 14 `discover*Catalog`).
- Общие утилиты вынесены в `control-center/src/core/adapters/shared.mjs`, адаптеры сгруппированы в `primary-providers.mjs`, `ide-providers.mjs`, `cli-providers.mjs`.
- `control-center`: `npm run build && npm test` (все unit/integration тесты PASS), `tests/desktop-installer-checks.ps1` PASS, `scripts/verify-tracked-eol.ps1` PASS, `scripts/verify-task-scope.ps1` PASS (`6/6`).
