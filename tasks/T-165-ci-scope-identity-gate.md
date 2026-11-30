# T-165 — Проверка task scope и commit identity на hosted CI (pull_request)

Статус: in_progress
Источник: A30-P1-07.

## Зона файлов

- `scripts/verify-task-scope.ps1`
- `scripts/lib/GitIdentity.psm1`
- `.github/workflows/quality-gate.yml`
- `tests/task-scope-regressions.ps1`
- `tests/git-identity-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-165-ci-scope-identity-gate.md`

## Приёмка

- `scripts/verify-task-scope.ps1` поддерживает режим `-AllowDetachedCi` с явными `-HeadRef` и `-HeadSha` для detached CI checkout без weakening проверок scope, чистоты рабочего дерева и однозначности карточки задачи.
- `Assert-GitCommitIdentity` поддерживает опциональный `-AllowGitHubMergeCommitter`, разрешающий committer `GitHub <noreply@github.com>` только для merge-коммитов с `>= 2` родителями при сохранении точного policy-автора и fail-closed отказа на одиночных коммитах.
- `.github/workflows/quality-gate.yml` на событии `pull_request` проверяет `verify-task-scope.ps1 -AllowDetachedCi` и `Assert-GitCommitIdentity -AllowGitHubMergeCommitter` под pinned PowerShell между `Verify exact pull request merge-result` и `Run quality gate and record tested revisions`.
- Регрессии в `tests/task-scope-regressions.ps1`, `tests/git-identity-regressions.ps1` и `tests/quality-gate-regressions.ps1` покрывают новые режимы и инварианты workflow.
