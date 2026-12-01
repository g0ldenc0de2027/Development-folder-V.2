# T-169 — Синхронизация состояния спецификации, handoff, LICENSE и закрытие слитых карточек (`W2-B`)

Статус: in_progress
Источник: волна `W2-B` (`A30-P1-15` и релизная готовность).

## Зона файлов

- `docs/handoff.md`
- `LICENSE`
- `spec/СОСТОЯНИЕ.md`
- `specification-system/tz_state.md`
- `tasks/T-004-rules-and-local-knowledge.md`
- `tasks/T-009-research-second-brain-and-agent-workflow.md`
- `tasks/T-039-task-card-closeout.md`
- `tasks/T-050-worktree-test-utf8.md`
- `tasks/T-059-audit-status-sync.md`
- `tasks/T-064-bounded-worktree-audit.md`
- `tasks/T-065-git-fixture-temp-ownership.md`
- `tasks/T-071-gate-download-deadline.md`
- `tasks/T-073-git-fixture-long-path.md`
- `tasks/T-078-card-merge-status.md`
- `tasks/T-079-fixture-marker-rollback.md`
- `tasks/T-080-viewer-list-status.md`
- `tasks/T-081-gate-docs.md`
- `tasks/T-082-viewer-snapshot.md`
- `tasks/T-084-git-identity-timeout.md`
- `tasks/T-085-developer-docs.md`
- `tasks/T-086-gate-doc-outcomes.md`
- `tasks/T-087-worktree-repair-docs.md`
- `tasks/T-088-kb-compact-help.md`
- `tasks/T-100-project-tracker-pilot.md`
- `tasks/T-101-project-tracker-readonly.md`
- `tasks/T-102-viewer-recovery.md`
- `tasks/T-103-project-progress-panel.md`
- `tasks/T-104-project-period-report.md`
- `tasks/T-105-project-evidence.md`
- `tasks/T-106-period-sort.md`
- `tasks/T-107-viewer-focus.md`
- `tasks/T-108-viewer-quickstart.md`
- `tasks/T-109-fixture-temp-docs.md`
- `tasks/T-110-task-scope-temp-root.md`
- `tasks/T-111-gate-neighbor-preservation.md`
- `tasks/T-112-viewer-task-count.md`
- `tasks/T-113-viewer-daily-overview.md`
- `tasks/T-114-viewer-progress-contract.md`
- `tasks/T-116-viewer-active-filters.md`
- `tasks/T-117-viewer-cost-core.md`
- `tasks/T-118-weighted-progress.md`
- `tasks/T-119-viewer-date-forecast.md`
- `tasks/T-120-viewer-forecast-display.md`
- `tasks/T-121-viewer-remaining-work.md`
- `tasks/T-122-remaining-work-reuse.md`
- `tasks/T-123-sync-panel-merge-history.md`
- `tasks/T-124-scope-change-explanation.md`
- `tasks/T-125-owner-decision-journal.md`
- `tasks/T-126-period-result-identity.md`
- `tasks/T-127-viewer-decision-journal.md`
- `tasks/T-128-viewer-cbr-fx.md`
- `tasks/T-133-viewer-journal-cutoff.md`
- `tasks/T-136-remaining-work-cutoff.md`
- `tasks/T-138-viewer-snapshot-sharing.md`
- `tasks/T-139-viewer-http-lifecycle.md`
- `tasks/T-152-literal-task-scope.md`
- `tasks/T-153-viewer-card-size.md`
- `tasks/T-154-viewer-json-types.md`
- `tasks/T-155-etalon-task-cards.md`
- `tasks/T-158-task-id-width.md`
- `tasks/T-160-viewer-csp-nonce.md`
- `tasks/T-161-kb-secret-capture-cleanup.md`
- `tasks/T-162-git-all-object-secret-scan.md`
- `tasks/T-163-canonical-portable-hooks.md`
- `tasks/T-164-runtime-identity-hardening.md`
- `tasks/T-165-ci-scope-identity-gate.md`
- `tasks/T-166-viewer-analytics-hardening.md`
- `tasks/T-167-worklog-velocity-monitor.md`
- `tasks/T-168-kb-hardening-and-native-links.md`
- `tasks/T-169-w2b-docs-state-and-card-closeout.md`

## Приёмка

- В `spec/СОСТОЯНИЕ.md` внесены датированные допуски для `T-125/T-127`, `T-128`, `T-155` и `T-167 (VEL-01)`.
- В `specification-system/tz_state.md` снято противоречие по допускам первого выпуска панели при сохранении привязки к версии `0.5.0`.
- `docs/handoff.md` приведён к единому заголовку H1 и актуальному текущему блоку без устаревших фиксированных ревизий.
- В корень репозитория добавлен `LICENSE` (`All rights reserved`).
- Закрыто (переведено в `merged`) 65 карточек уже слитых PR в `tasks/`.
