# T-523 — Hotfix: pass `-RepositoryRoot` from trusted `pre-push` hook to `quality-gate.ps1`

Статус: done

## Зона файлов

- `tasks/T-523-prepush-quality-gate-reporoot.md`
- `tasks/INDEX.md`
- `.githooks/pre-push`
- `scripts/quality-gate.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `scripts/quality-gate.ps1` принимает опциональный `[string]$RepositoryRoot` (по умолчанию `Join-Path $PSScriptRoot '..'`), сохраняя загрузку доверенных вспомогательных скриптов (`verify-runtime.ps1`, `lib/GitIdentity.psm1`, `scan-git-objects.ps1`, `lib/StudioWorkflow.psm1`) из `$PSScriptRoot`.
- Оба вызова `$gate_root/scripts/quality-gate.ps1` в `.githooks/pre-push` (строки 166 и 198) передают `-RepositoryRoot "$repo_root"`, устраняя `GIT_IDENTITY_HOOK_GIT_DIR_MISMATCH` при запуске канонического хука из `.worktrees/main` для рабочей ветки.
- В `tests/quality-gate-regressions.ps1` добавлен Red→Green-тест, проверяющий, что каждый вызов `$gate_root/scripts/quality-gate.ps1` в `.githooks/pre-push` передаёт `-RepositoryRoot "$repo_root"`, а `scripts/quality-gate.ps1` объявляет `[string]$RepositoryRoot` и использует его при вычислении `$repoRoot`.
