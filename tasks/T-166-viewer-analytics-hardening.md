# T-166 — Стабилизация просмотрщика, аналитики и кэша ЦБ

Статус: in_progress
Источник: A30-P1-09, A30-P1-10, A30-P1-11, A30-P1-12, A30-P1-13.

## Зона файлов

- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `scripts/lib/ProjectPeriod.psm1`
- `scripts/lib/ProjectDecisionJournal.psm1`
- `scripts/lib/ProjectRemainingWork.psm1`
- `scripts/lib/ProjectCbrFx.psm1`
- `tests/project-cbr-fx-regressions.ps1`
- `tests/project-decision-journal-regressions.ps1`
- `tests/project-remaining-work-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-166-viewer-analytics-hardening.md`

## Приёмка

- `Update-DecisionJournals` сравнивает `approvedAt` и `decisionAsOf` как типизированные `[DateTimeOffset]` с явной проверкой `$null`.
- `Read-ProjectHistory` валидирует поля событий и все элементы `coverage` (`type`, `from`, `until`, `from < until`) до слияния с журналом решений, сохраняя `historyState = 'partial'` без HTTP 500 при битом `history.json`.
- `Read-ProjectDecisionJournal` очищает UTF-8 BOM через `.TrimStart([char]0xFEFF)`.
- `Get-ProjectRemainingWork` валидирует `reason` на всех baselines и синхронизирует `scopeChanges`/`$transitionIndex` на всех днях независимо от `$snapshot.state`; `Get-RemainingWorkView` берёт `coverage` напрямую из `decisionSnapshot` при `decisionsPath` даже при наличии `unmappedItems`.
- `ProjectCbrFx.psm1` экспортирует `Read-CbrUsdRateCache`, `project-viewer.ps1` синхронно прогревает `$fxState.latest` из локального кэша до старта listener, а `renderCost` выводит отдельные строки плана/остатка труда и ИИ в исходных валютах.
