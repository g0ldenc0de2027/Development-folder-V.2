# T-496 — Control Center: hourly telemetry, wave/task attribution, and multi-account quota pool

Статус: done

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/multi-account-telemetry.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/fleet-multiaccount-telemetry.test.mjs`
- `tasks/T-496-fleet-hourly-wave-multiaccount-telemetry.md`

## Приёмка

- `telemetry-collector.mjs`: добавлен бакет `lastHour` (`nowMs - 3600_000`), почасовой ряд `hourlySeries` (24 локальных часа с разбивкой по провайдерам) и компактный список недавних сессий `recentSessionSamples` (7 дней, максимум 500 записей).
- `multi-account-telemetry.mjs`: строгая нормализация аккаунтов `normalizeFleetAccount` / `normalizeFleetAccountsList` (лимит 64 аккаунта, проверка ID/чисел/границ `0..100`), `buildHourlySeries24`, `buildWaveCostBreakdown` (отделение фоновых desktop-монолитов `> 100M` токенов от расчёта средней стоимости задачи/волны), `buildMultiAccountPoolSummary` (объединение живых первичных аккаунтов и пользовательских доп. аккаунтов Antigravity/Codex/custom AI, учёт отключённых аккаунтов и совокупного `%` остатка лимитов).
- `config-store.mjs`: поле `fleetAccounts` с нормализацией в `normalizeControlConfig`.
- `usage-economics.mjs` + `registry.mjs`: включение `hourlySeries`, `multiAccountPool`, `waveTelemetry` в снапшот; защищённый инструмент `app_fleet_accounts` (`list`, `upsert`, `toggle`, `remove`, строгая схема `additionalProperties: false`), требующий `_appToken` для всех мутирующих действий.
- `fleet-economics-panel.mjs` + `operations-views.mjs` + `app-click-handler.mjs`: панель уровня премиум с переключателем периодов (`1 час` / `Сегодня` / `7 дн.` / `30 дн.` / `Всё время`), переключателем шкалы `Линейная` / `Лог`, непереносимыми значениями (`white-space: nowrap`), SVG-графиком `24ч` / `14д`, таблицей волн и задач с раскрытием desktop-монолитов, шкалой остатков лимитов и формой добавления/редактирования аккаунтов. Без правок `styles.css`.
- Тесты `control-center/test/fleet-multiaccount-telemetry.test.mjs` подключены в `control-center/package.json`.
- Проверки: `npm run ds:check`, `npm run build`, `npm test`, `tests/df-architecture-checks.ps1`, LF EOL, перекрёстное ревью Codex + Kimi, полный `pre-push` `QUALITY-GATE=PASS`.
