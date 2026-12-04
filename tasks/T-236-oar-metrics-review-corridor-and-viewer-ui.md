# T-236 — OAR Metrics, Reviewer Calibration Corridor, pass^k, and Viewer UI Polish

Статус: done

## Зона файлов

- `tasks/T-236-oar-metrics-review-corridor-and-viewer-ui.md`
- `scripts/lib/ProjectForecast.psm1`
- `scripts/lib/ProjectVelocity.psm1`
- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tests/project-forecast-regressions.ps1`
- `tests/project-velocity-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tests/project-viewer-ui-regressions.ps1`

## Приёмка

- В `scripts/lib/ProjectForecast.psm1` реализован и экспортирован `Get-ProjectGovernanceMetrics` (и встроен в `Get-ProjectDoraAiMetrics`): `OAR` (`<= 8 min` target, `> 20 min` alert), бейдж `CALIBRATING (n < 15)`, двусторонний коридор ревьюверов `60-85%` (`> 95%` rubber-stamp / `< 30%` noise), а также `pass^k` и Stop Rules.
- В `scripts/lib/ProjectVelocity.psm1` (`Get-ProjectVelocityReport`) добавлены поля калибровки `CALIBRATING (n < 15)` / `CALIBRATED` и `OAR` summary без поломки существующего контракта KPI.
- В `scripts/project-viewer.ps1` и `scripts/project-viewer.html` добавлены приоритизация Exception Queue с объяснением `why`, индикация `Dry-Run / Preview`, телеметрия governance corridor (`OAR <= 8m`, `60-85%`) и явная bidi-изоляция (`dir="ltr"`) для SHA/кода/URL в RTL-локали `ar` с сохранением 100% паритета ключей по всем 10 локалям.
- Регрессионные наборы `project-forecast-regressions.ps1`, `project-velocity-regressions.ps1`, `project-viewer-regressions.ps1`, `project-viewer-ui-regressions.ps1` и аудит области/worktree проходят без ошибок.
