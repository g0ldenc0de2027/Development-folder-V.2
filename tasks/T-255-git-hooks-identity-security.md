# T-255 — Harden Git hooks, identity verification, and task-scope isolation

Статус: done

## Цель

Устранить P1-уязвимости и дефекты изоляции в Git-хуках, проверках идентичности и контроле зоны задачи (`V319-GIT-02` + `V319-GIT-01`):
- экспортировать общие хелперы `Clear-GitEnvironment`, `Restore-GitEnvironment`, `Invoke-CleanGit` (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `--no-pager`, `--no-optional-locks`, `core.fsmonitor=false`) и `Test-GitIdentityEnvironmentBlockError` из `scripts/lib/GitIdentity.psm1`;
- перевести `scripts/verify-task-scope.ps1`, `scripts/verify-pr-merge-result.ps1` и `scripts/task-worktree-audit.ps1` на `Invoke-CleanGit` для исключения обхода через `GIT_DIR` / `GIT_WORK_TREE` / `GIT_CONFIG_*`;
- блокировать (`BLOCKED`) non-bare worktree, сообщающий `core.bare=true`, в `scripts/task-worktree-audit.ps1`;
- сделать `.githooks/pre-push` fail-closed при отсутствии `verify-push-size.ps1`, нормализовать `git rev-parse --show-toplevel` через `cygpath -aw`, проверять нулевой `local_sha` до `local_ref != current_ref` и поддерживать 40/64-символьные SHA;
- усилить `verify-git-identity.ps1`, `verify-git-hook-context.ps1` и `scripts/github/configure-local.ps1` (`Clear-GitEnvironment`, строгий regex логина, проверка `$RemoteName`/`$RemoteUrl` при пустом `-CommitRange`, `Get-Command gh`, переименование `$profile -> $githubProfile`, ограниченный `GIT_TERMINAL_PROMPT=0`);
- исправить вакуумный тест `GIT-ID-018` и добавить негативные регрессии для `GIT_DIR`-poisoning, rename/delete вне зоны, detached HEAD, missing/duplicate карт задач, `core.bare=true` и отсутствующего `verify-push-size.ps1`.

## Зона файлов

- `.githooks/pre-push`
- `scripts/github/configure-local.ps1`
- `scripts/lib/GitIdentity.psm1`
- `scripts/task-worktree-audit.ps1`
- `scripts/verify-git-hook-context.ps1`
- `scripts/verify-git-identity.ps1`
- `scripts/verify-pr-merge-result.ps1`
- `scripts/verify-task-scope.ps1`
- `tasks/T-255-git-hooks-identity-security.md`
- `tests/git-identity-regressions.ps1`
- `tests/pr-merge-result-regressions.ps1`
- `tests/task-scope-regressions.ps1`
- `tests/task-worktree-regressions.ps1`

## Приёмка

- `sh -n` для `.githooks/pre-commit` и `.githooks/pre-push` завершается с кодом 0.
- `tests/git-identity-regressions.ps1` (44/44), `tests/task-scope-regressions.ps1` (19/19), `tests/task-worktree-regressions.ps1` (34/34) и `tests/pr-merge-result-regressions.ps1` проходят без ошибок.
- Полный `scripts/quality-gate.ps1` и hosted CI `quality-gate` завершаются со статусом `PASS`.
