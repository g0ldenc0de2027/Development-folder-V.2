# T-261 — viewer hardening test quality

Статус: in_progress

## Зона файлов

- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `scripts/update-project-owner-decisions.ps1`
- `scripts/sync-project-merge-history.ps1`
- `scripts/lib/ProjectCbrFx.psm1`
- `scripts/lib/ProjectRemainingWork.psm1`
- `scripts/lib/ProjectForecast.psm1`
- `tests/project-viewer-regressions.ps1`
- `tests/project-cbr-fx-regressions.ps1`
- `tests/project-decision-journal-regressions.ps1`
- `tests/project-remaining-work-regressions.ps1`
- `tests/project-forecast-regressions.ps1`
- `tests/project-merge-history-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-261-viewer-hardening-test-quality.md`

## Приёмка

- Защита цепочки родителей от `ReparsePoint` (`Assert-PlainPath` / `Assert-CbrPlainPath`) добавлена в `update-project-owner-decisions.ps1`, `ProjectCbrFx.psm1` и чтение `$RegistryPath` в `project-viewer.ps1` с негативными регрессиями.
- `ProjectCbrFx.psm1` открывает кэш через `FileShare.Read -bor Delete` и обновляет существующий кэш атомарно через `[IO.File]::Replace`.
- `ProjectRemainingWork.psm1` требует явный ISO-8601 UTC-offset в датах без нарушения контракта `PRG-008`.
- `ProjectForecast.psm1` при `$null -eq $RemainingWeight` и переданном `-CompletedAt` возвращает `not_assessed` (`scope_unavailable`) вместо `PROJECT_FORECAST_INVALID_INPUT`.
- `sync-project-merge-history.ps1` поддерживает управляемый allowlist префиксов (`-AllowedNonTaskBranchPrefixes`) и карту веток (`-BranchTaskMap`) при сохранении fail-closed поведения по умолчанию.
- `project-viewer.ps1` оборачивает `$fxWorker` в `try/catch`; `project-viewer.html` убирает заглушку `'Дата ожидания: нет даты'`, нативно блокирует `refresh-card` и защищает `load(refresh)` от устаревших ответов.
- Ослаблены хрупкие текстовые regex в `tests/quality-gate-regressions.ps1` (`L490-564`), добавлены process-level тест обрыва клиента и защита HTTP-тестов от гонки портов и жёсткого `3 с` порога.
