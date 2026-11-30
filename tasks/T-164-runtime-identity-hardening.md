# T-164 — Усиление проверок runtime, Git identity, refs/replace и merge-result регрессий

Статус: in_progress
Источник: A30-P1-02, A30-P1-03, A30-P1-04, A30-P1-05, A30-P1-08.

## Зона файлов

- `scripts/verify-runtime.ps1`
- `scripts/lib/GitIdentity.psm1`
- `scripts/verify-pr-merge-result.ps1`
- `tests/git-identity-regressions.ps1`
- `tests/pr-merge-result-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-164-runtime-identity-hardening.md`

## Приёмка

- `scripts/verify-runtime.ps1` проверяет `$version.PreReleaseLabel` и `[System.Management.Automation.SemanticVersion]`, отклоняя prerelease-сборки вроде `7.6.10-rc.1` и `7.6.11-rc.1`.
- `Assert-GitWorktreeEnvironment` в `HookContext` при отсутствии `--worktree` `user.name` / `user.email` сверяет env-значения с эффективным non-env конфигом репозитория (`config --get`), позволяя вернуть исправимый exit `24` вместо ложного `23`, и сохраняя exit `23` при несовпадении.
- `Invoke-GitIdentityProcess` и `Invoke-GitReadOnly` передают `--no-replace-objects`, а `Assert-GitCommitIdentity` и `scripts/verify-pr-merge-result.ps1` отклоняют любые `refs/replace/` fail-closed.
- `tests/pr-merge-result-regressions.ps1` использует общий `tests/git-fixture-temp.ps1` и допускает безопасный `-TempRoot` вне `%TEMP%`, а также проверяет отказ при наличии `refs/replace/`.
- `Initialize-GitWorktreeConfig` выставляет `core.repositoryformatversion = 1`, если формат отсутствует или равен `0`.
