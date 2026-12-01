# T-167 — Модуль «Worklog & Velocity» (`VEL-01`)

Статус: in_progress
Источник: волна `W1-B` (часть 2) и утверждённая спецификация `VEL-01`.

## Зона файлов

- `scripts/lib/ProjectPeriod.psm1`
- `scripts/lib/ProjectVelocity.psm1`
- `scripts/sync-project-ci-telemetry.ps1`
- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tests/project-velocity-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-167-worklog-velocity-monitor.md`

## Приёмка

- `ProjectPeriod.psm1` поддерживает почасовые окна (`-Hours 1|3|12|24|48` и `-Granularity hour`) и почасовые бакеты без нарушения дневной обратной совместимости.
- `ProjectVelocity.psm1` строит 100% локально (без сети) `Get-ProjectVelocityReport` по локальному Git (`--no-replace-objects`, кэш по `HeadSha`), опциональной CI-телеметрии, ручному таймлогу и стоимости.
- `sync-project-ci-telemetry.ps1` атомарно (`File::Replace`, защита от symlink/reparse points) сохраняет длительности workflow runs и cycle time PR в локальный JSON.
- `project-viewer.ps1` добавляет маршрут `GET /velocity` с валидацией параметров, защитой путей и сохранением всех AST-инвариантов listener-цикла.
- `project-viewer.html` выводит 4 слоя («KPI и окна» → «Почасовой/подневной SVG и теплокарта 24×7» → «S/M/L/XL и Worklog» → «Калибратор планирования Факт → План с экспортом JSON и Markdown») без `innerHTML`, совместимо с CSP nonce и обеими темами.
