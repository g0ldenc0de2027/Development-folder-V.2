# T-186 — Optimize git-object-secret-scan auto-GC fixtures and enforce core.autocrlf=false in df task new

Статус: in_progress

## Зона файлов

- `tasks/T-186-gate-perf-and-worktree-autocrlf.md`
- `tests/git-object-secret-scan-regressions.ps1`
- `scripts/df.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- В `tests/git-object-secret-scan-regressions.ps1` фикстуры `Enable-AutoGcFixture` переведены на `gc.auto=1` с детерминированным триггером бакета `17/` (`New-AutoGcTriggerBlobSet`), сохраняя все 32 реальные проверки (включая `-GitTimeoutSeconds 2` на 6800 объектах) и ускоряя полный `quality-gate` в разы.
- В `scripts/df.ps1` команда `df task new` автоматически устанавливает `core.autocrlf=false` в `--worktree` конфигурации, что покрыто регрессией в `tests/df-cli-regressions.ps1`.
- Все 4 файла строго LF UTF-8 без BOM, локальные и hosted `quality-gate` проверки зелёные.
