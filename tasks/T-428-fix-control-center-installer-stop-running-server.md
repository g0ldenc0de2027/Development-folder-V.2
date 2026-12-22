# T-428 — Fix install-control-center.ps1 StopRunningServer forward-slash matching and CIM DateTime handling

Статус: merged

## Зона файлов

- `tasks/T-428-fix-control-center-installer-stop-running-server.md`
- `tasks/INDEX.md`
- `scripts/install-control-center.ps1`
- `tests/desktop-installer-checks.ps1`

## Приёмка

- В [scripts/install-control-center.ps1](../scripts/install-control-center.ps1) функция `Get-PluginLockingProcesses` экранирует путь по сегментам (`-split '[\\/]+'`) с разделителем `[\\/]+`, корректно распознавая процессы `node.exe` как с `\` так и с `/` (как их запускает Antigravity MCP host).
- Вынесен helper `Stop-PluginLockingProcesses`, который напрямую обрабатывает `$lp.CreationDate -is [datetime]` (устраняя молчаливый `FormatException` при передаче `System.DateTime` в `ManagementDateTimeConverter.ToDateTime`), и повторно останавливает перезапущенный процесс непосредственно перед `Move-DirectoryWithRetry`.
- В [tests/desktop-installer-checks.ps1](../tests/desktop-installer-checks.ps1) добавлена регрессионная проверка на нормализацию разделителей, обработку `[datetime]` и точность regex без префиксных коллизий.
- Подтверждено локально и в hosted CI: `tests/desktop-installer-checks.ps1`, `verify-task-scope.ps1 -TaskId T-428`, `task-worktree-audit.ps1`, `quality-gate.ps1` и живое обновление локального плагина `%USERPROFILE%\.gemini\config\plugins\df-control-center` c `-Force -StopRunningServer` без `-SkipTests`.
