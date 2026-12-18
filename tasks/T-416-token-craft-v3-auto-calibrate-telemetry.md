# T-416 — Integrate Reconciled Token Craft v3 (`savings_events`) & Auto-Calibrate Immunity Telemetry (from PR #299 / T-315)

Статус: merged

## Зона файлов

- `tasks/T-416-token-craft-v3-auto-calibrate-telemetry.md`
- `tasks/INDEX.md`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- В `token-craft-telemetry.mjs` поверх инвариантов `main` (`R-028`, `T-402`, строгая UTC-валидация `instantSql`, `sourceState`, `undated_runs`, `incomplete` и знаковые счётчики `tokenCraftChange`) добавлена поддержка таблицы `savings_events` с дедупликацией по `id` относительно `ccr_entries`, детализация `byKind`, `storageMode` и read-only fallback `?immutable=1`.
- Добавлен read-only модуль `auto-calibrate-telemetry.mjs` (с фильтрацией секретов через `redactSecrets`, проверкой `isFile()` и маскированием домашнего каталога), интегрированный в `usage-economics.mjs`, компактную сводку MCP (`get_control_center_status`) и панель `renderAutoCalibratePanel` в `operations-views.mjs`.
- Подтверждено локально и в CI: `control-center` `npm run ds:check`, `npm run build`, `npm test` (включая `R-028`, `T-402`, `T-405`, `T-414` и новый регрессионный тест `T-416`), `verify-task-scope.ps1` и `quality-gate-regressions.ps1` проходят со статусом PASS.
