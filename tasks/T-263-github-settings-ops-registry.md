# T-263 — Sync GitHub settings verifier, quarantine config, task registry, and long-path doctor diagnostics

Статус: done

## Зона файлов

- `tasks/T-263-github-settings-ops-registry.md`
- `tasks/INDEX.md`
- `tasks/T-169-w2b-docs-state-and-card-closeout.md`
- `tasks/T-170-kb-record-split-and-fixes.md`
- `tasks/T-171-viewer-a11y-evidence-and-cache.md`
- `tasks/T-222-spec-lifecycle-engine.md`
- `tasks/T-223-multi-ai-workflow.md`
- `tasks/T-224-factory-sdd-and-nested-agents.md`
- `tasks/T-225-dora-forecast-and-viewer-dashboard.md`
- `tasks/T-256-mcp-egress-kb2-hardening.md`
- `tasks/T-258-control-center-ci-perf.md`
- `tasks/T-259-security-gate-hygiene.md`
- `tasks/T-260-factory-atomic-lockparsers.md`
- `tasks/T-261-viewer-hardening-test-quality.md`
- `tasks/T-262-backup-inbox-kb-schema2.md`
- `scripts/github/verify-settings.ps1`
- `scripts/github/check-squash-preflight.ps1`
- `scripts/github/merge-reviewed-pr.ps1`
- `scripts/github/configure-local.ps1`
- `config/github/repository.json`
- `config/github/main-ruleset.json`
- `config/github/actions-policy.json`
- `config/security/tools.json`
- `scripts/task-worktree-audit.ps1`
- `.githooks/pre-commit`
- `.githooks/pre-push`
- `scripts/df.ps1`
- `tests/github-merge-regressions.ps1`
- `tests/task-worktree-regressions.ps1`
- `tests/git-identity-regressions.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- `scripts/github/verify-settings.ps1` читает все флаги (`mergeMethods`, `vulnerabilityAlerts`, `dependabotSecurityUpdates`, `target`, `strict_required_status_checks_policy`) из JSON-манифестов, использует `-cne` с безопасным `actual`, выставляет UTF-8 `OutputEncoding` и bounded timeout/retries на read-only `gh` запросах (как и `check-squash-preflight.ps1`, `merge-reviewed-pr.ps1`, `configure-local.ps1`).
- `config/github/*.json` и `config/security/tools.json` актуализированы на дату живой проверки `2026-12-06`.
- Хардкод `T-013` удалён из `scripts/task-worktree-audit.ps1`, `.githooks/pre-commit`, `.githooks/pre-push` в пользу `config/worktree-quarantine.json`.
- Все 13 слитых карточек `in_progress` закрыты в `done`, `df task index` и `tasks/INDEX.md` пересобраны (`0 unknown`, `0 in_progress`, отражены пропущенные исторические ID), `df task audit` проверяет устаревшие слитые карточки `in_progress`, а `df doctor` диагностирует `LongPathsEnabled` и `core.longpaths`.
- Регрессионные тесты и `scripts/quality-gate.ps1` пройдены с `QUALITY-GATE=PASS`.
