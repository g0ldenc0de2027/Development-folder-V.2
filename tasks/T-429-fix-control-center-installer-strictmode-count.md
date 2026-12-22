# T-429 — Wrap Get-PluginLockingProcesses poll in @() under StrictMode in install-control-center.ps1

Статус: merged

## Зона файлов

- `tasks/T-429-fix-control-center-installer-strictmode-count.md`
- `tasks/INDEX.md`
- `scripts/install-control-center.ps1`
- `tests/desktop-installer-checks.ps1`

## Приёмка

- В [scripts/install-control-center.ps1](../scripts/install-control-center.ps1) вызов `(Get-PluginLockingProcesses -TargetDir $TargetDir).Count` в цикле ожидания `Stop-PluginLockingProcesses` обёрнут в `@(...)`, чтобы `Set-StrictMode -Version Latest` не падал на единичном `CimInstance`.
- В [tests/desktop-installer-checks.ps1](../tests/desktop-installer-checks.ps1) добавлена регрессионная проверка на наличие `@(Get-PluginLockingProcesses -TargetDir $TargetDir).Count` и отсутствие небезопасного `((Get-PluginLockingProcesses -TargetDir $TargetDir).Count`.
- Подтверждено локально и в hosted CI: `tests/desktop-installer-checks.ps1`, `verify-task-scope.ps1 -TaskId T-429`, `task-worktree-audit.ps1`, `quality-gate.ps1` и живое обновление локального плагина `%USERPROFILE%\.gemini\config\plugins\df-control-center` c `-Force -StopRunningServer` без `-SkipTests`.
