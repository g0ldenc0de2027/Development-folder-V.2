# T-314 — Add Token Craft savings summary to DF Control Center

Статус: ready_for_review

## Зона файлов

- `tasks/T-314-token-craft-panel-summary.md`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- Read-only и fail-open сборщик `readTokenCraftSummary()` читает `%LOCALAPPDATA%\token-craft\ccr.sqlite` (`ccr_entries`) без раскрытия локальных путей и без падения при отсутствии БД.
- `usage-economics`, `mission-control`, верхняя лента сигналов и `get_control_center_status` выводят сводку «Должно было быть → Стало · Экономия (% / токены / $)».
- UI бандл `dist/app.html` собран (`npm run build`) и все тесты `npm test` (включая регрессионный тест `T-314`) проходят.
