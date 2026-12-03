# T-204 — ProjectVelocity Math, DST Hourly Grid, Cache Bound & CI Telemetry Pagination

Статус: done

## Зона файлов

- `tasks/T-204-velocity-dst-cache-telemetry.md`
- `scripts/lib/ProjectVelocity.psm1`
- `scripts/sync-project-ci-telemetry.ps1`
- `tests/project-velocity-regressions.ps1`

## Приёмка

- Устранён двойной учёт `ciMinutes` в `series.hourly` (агрегация только по реальным CI runs `$windowRuns`).
- Почасовая сетка `series.hourly` переведена на UTC-итерацию с `TimeZoneInfo.ConvertTime`, корректно проходящую переходы DST (spring-forward / fall-back).
- Для последующих коммитов внутри активной сессии используется фактический интервал `$diff` без нижнего порога `StartPadMinutes`.
- `costPerPrUsd` вычисляется по числу уникальных PR проекта (с fallback на коммиты), согласованно с `costPerPrRub` и с установкой `costStatus = 'estimated'`.
- `$script:GitWorklogCache` ограничен 1 записью на корень репозитория (перезапись при смене `HEAD`), окно `custom` ограничено максимумом `366` дней.
- В `sync-project-ci-telemetry.ps1` зафиксирован `per_page=100` на всех страницах и предпочтение `run_started_at` для длительности CI run.
- Пройдены `project-velocity-regressions.ps1`, `project-viewer-regressions.ps1`, `df gate -Quick`, `df task scope`, `df doctor -Release` и hosted CI.
