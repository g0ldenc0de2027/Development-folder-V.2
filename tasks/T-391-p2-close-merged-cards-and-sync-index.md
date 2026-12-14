# T-391 — Close 36 merged in_progress task cards and refresh tasks/INDEX.md

Статус: in_progress

## Зона файлов

- `tasks/T-391-p2-close-merged-cards-and-sync-index.md`
- `tasks/INDEX.md`
- `tasks/T-298-control-config-lock.md`
- `tasks/T-303-github-rules-drift.md`
- `tasks/T-307-verify-task-evidence.md`
- `tasks/T-308-close-published-task-cards.md`
- `tasks/T-311-integrate-git-hook-fixes.md`
- `tasks/T-340-close-t326-card.md`
- `tasks/T-341-period-labor.md`
- `tasks/T-342-work-calendar.md`
- `tasks/T-343-delegated-scope.md`
- `tasks/T-344-template-origin.md`
- `tasks/T-345-large-plan-budget.md`
- `tasks/T-346-plan-buffer-source.md`
- `tasks/T-347-token-craft-period.md`
- `tasks/T-348-token-craft-volume.md`
- `tasks/T-350-dashboard-snapshot-keys.md`
- `tasks/T-351-control-center-initial-tab.md`
- `tasks/T-352-desktop-search-status.md`
- `tasks/T-354-control-center-validation-docs.md`
- `tasks/T-355-project-intake-guidance.md`
- `tasks/T-356-viewer-theme-combinations.md`
- `tasks/T-357-control-center-installer-location.md`
- `tasks/T-358-handover-source-notice.md`
- `tasks/T-364-deps-project-location.md`
- `tasks/T-369-json-sync-before-replace.md`
- `tasks/T-370-refresh-task-index.md`
- `tasks/T-371-task-list-worktree-state.md`
- `tasks/T-372-shared-kb-dated-counts.md`
- `tasks/T-373-viewer-localized-task-count.md`
- `tasks/T-374-kb-test-utf8-reader.md`
- `tasks/T-375-dual-kb-count-provenance.md`
- `tasks/T-376-doctor-diagnostic-labels.md`
- `tasks/T-377-kb-snapshot-sources.md`
- `tasks/T-378-viewer-task-summary-counts.md`
- `tasks/T-379-docs-fixture-reader-deadlines.md`
- `tasks/T-380-guide-catalog-counts.md`
- `tasks/T-383-cross-ide-memory-plan.md`

## Приёмка

- Все 36 ранее слитых карточек `in_progress` переведены в `merged` без изменения прочего содержимого; `tasks/INDEX.md` перегенерирован через `df task index -Write`.
- `df task audit` подтверждает `staleCount: 0`; пройдены `df-docs-and-gc-regressions.ps1`, `quality-gate-regressions.ps1` и `verify-tracked-eol.ps1`.
