# T-203 — Gate, Hooks, Task Scope/GC, Push-Size & Scanner Hardening (with #137/#138)

Статус: done

## Зона файлов

- `tasks/T-203-gate-hooks-ci-hardening.md`
- `scripts/verify-task-scope.ps1`
- `scripts/df.ps1`
- `scripts/verify-push-size.ps1`
- `scripts/quality-gate.ps1`
- `scripts/scan-git-objects.ps1`
- `.githooks/pre-push`
- `.githooks/pre-auto-gc`
- `.github/workflows/quality-gate.yml`
- `tests/quality-gate-regressions.ps1`
- `tests/push-size-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- `verify-task-scope.ps1` принимает `-ProjectRoot` и использует `--no-replace-objects`; `df task scope` пробрасывает `-ProjectRoot`.
- `df task gc` использует `-D` для веток с подтверждённым merge/squash, распознаёт multi-commit squash merge через `git patch-id --stable` и безопасно очищает missing-dir worktree через `worktree prune`.
- `verify-push-size.ps1` дополнен `git diff --name-only --diff-filter=ACMR` проверкой запрещённых расширений, `--no-replace-objects` и `Dispose()`.
- В `.githooks/pre-push` добавлен fallback на `$gate_root/scripts/verify-push-size.ps1`; в `.githooks/pre-auto-gc` `repo_root` и `script_root` конвертируются через `cygpath -aw`.
- В `quality-gate.ps1` (идея PR `#137`) JSON-манифесты проверяются динамически по `config/**/*.json`, ожидание stdout/stderr в `Invoke-RegressionSuitePool` ограничено таймаутом 5с, а отпечаток SHA-256 в `tests/quality-gate-regressions.ps1` обновлён осознанно.
- В `.github/workflows/quality-gate.yml` подключён `verify-push-size.ps1` на PR и проверка JS синтаксиса embedded `<script>` viewer'а через `node --check` (идея PR `#138`).
- В `scan-git-objects.ps1` удалена лишняя запись и `Flush($true)` по каждому объекту в `$objectsDirectory` и исправлена ошибка `StrictMode` на `$primaryError` типа `[Exception]`.
- Пройдены `quality-gate-regressions.ps1`, `task-worktree-regressions.ps1`, `task-scope-regressions.ps1`, `push-size-regressions.ps1`, `git-object-secret-scan-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `df gate -Quick`, `df task scope`, `df doctor -Release` и hosted CI.
