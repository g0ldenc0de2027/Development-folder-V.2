# T-427 — Pass DF_CONTROL_V2_ROOT in install-control-center.ps1 for standalone design-system tests

Статус: merged

## Зона файлов

- `tasks/T-427-fix-control-center-installer-standalone-ds-tests.md`
- `tasks/INDEX.md`
- `scripts/install-control-center.ps1`
- `control-center/test/design-system.test.mjs`
- `tests/desktop-installer-checks.ps1`

## Приёмка

- В [scripts/install-control-center.ps1](../scripts/install-control-center.ps1) вокруг `& npm test` устанавливается `$env:DF_CONTROL_V2_ROOT = $repoRoot` с восстановлением прежнего значения в `finally`, чтобы тесты в standalone staging-директории имели доступ к корневым контрактам `contracts/`.
- В [control-center/test/design-system.test.mjs](../control-center/test/design-system.test.mjs) константа `REPO_ROOT` учитывает `process.env.DF_CONTROL_V2_ROOT` (с fallback на `path.resolve(CC_ROOT, '..')`).
- В [tests/desktop-installer-checks.ps1](../tests/desktop-installer-checks.ps1) расширена регрессионная проверка на наличие `$env:DF_CONTROL_V2_ROOT = $repoRoot` перед `& npm test` и очистки `Remove-Item Env:DF_CONTROL_V2_ROOT`.
- Подтверждено локально и в hosted CI: `tests/desktop-installer-checks.ps1`, `control-center` (`npm test` 243/243, в том числе с `DF_CONTROL_V2_ROOT`), `verify-task-scope.ps1 -TaskId T-427`, `task-worktree-audit.ps1`, `quality-gate.ps1` и живое обновление локального плагина `%USERPROFILE%\.gemini\config\plugins\df-control-center`.
