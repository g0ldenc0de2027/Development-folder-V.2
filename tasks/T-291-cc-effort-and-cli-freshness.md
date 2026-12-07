# T-291 — Вывести в UI аналитики DF Control Center Усилие, Версию CLI, Свежесть, Дату проверки CLI и кнопку/автопроверку свежести

Статус: done

## Цель

Доработать контур аналитики `DF Control Center` для отображения полного профиля запуска и актуальности инструментов каждого ИИ:
- В `control-center/src/core/arbiter-bridge.mjs` читать из `model_telemetry_stats` поля `effort_level`, `cli_version`, `cli_latest_version`, `cli_freshness_status`, `cli_last_checked_utc` и добавить безопасную запись результатов проверки свежести CLI обратно в `runtime.sqlite` (`writeCliFreshnessToArbiter`).
- В `control-center/src/core/cli-freshness.mjs` реализовать кешируемую (TTL 6ч) проверку свежести установленных CLI против npm registry с принудительной и периодической фоновой проверкой.
- В `control-center/src/modules/fleet-models.mjs`, `control-center/src/modules/usage-economics.mjs`, `control-center/src/ui/views/operations-views.mjs` и `control-center/src/ui/app.mjs` вывести столбцы и индикаторы **ИИ + Модель + Усилие + Версия CLI + Свежесть + Дата последней проверки**, а также кнопку ручной проверки и периодическую автопроверку.

## Зона файлов

- `control-center/src/core/arbiter-bridge.mjs`
- `control-center/src/core/cli-freshness.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/control-center.test.mjs`
- `CHANGELOG.md`
- `tasks/T-291-cc-effort-and-cli-freshness.md`
- `tasks/INDEX.md`

## Приёмка

- В `DF Control Center` на вкладках флота и аналитики отображаются `ИИ`, `Модель`, `Усилие`, `Версия CLI`, `Свежесть CLI`, `Последняя проверка` и кнопка проверки свежести + автоматическая периодическая проверка по TTL.
- Юнит-тесты `control-center/test/control-center.test.mjs` (включая оффлайн-проверку `checkAllCliFreshness`, запись/чтение SQLite и рендер UI), `npm run build`, кросс-вендорное ревью `codex exec`, локальный `quality-gate.ps1` и облачный CI проходят без ошибок.
