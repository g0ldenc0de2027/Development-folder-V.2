# T-315 — Integrate Token Craft v3 (`savings_events` + `?immutable=1`) and Auto-Calibrate (`memory.sqlite`) into DF Control Center

Статус: ready_for_review

## Зона файлов

- `tasks/T-315-token-craft-v3-and-auto-calibrate.md`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- `readTokenCraftSummary()` поддерживает `savings_events` (без дублирования с `ccr_entries`), объединение primary + sandbox-fallback БД и read-only `?immutable=1` fallback при заблокированном WAL/shm.
- `readAutoCalibrateSummary()` читает `%LOCALAPPDATA%\auto-calibrate\memory.sqlite` fail-open и read-only без утечки локальных путей и секретов.
- Панели `Token Craft` (разбивка по инструментам) и `Auto-Calibrate` (стадии `ACTIVE/CANDIDATE/QUARANTINE/DEPRECATED`, `BLOCKED`, `Prevention Rate`, `Tripped Breakers`, топ инстинктов) отображаются в `usage-economics`, `mission-control` и `get_control_center_status`.
- `npm run build` и `npm test` в `control-center/` (включая регрессионные тесты `T-315` и XSS-экранирование) проходят полностью.
