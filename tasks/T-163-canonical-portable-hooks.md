# T-163 — Канонические переносимые Git hooks через shared common-dir

Статус: in_progress
Источник: A30-P0-01, PORT-01.

## Зона файлов

- `scripts/github/install-portable-hooks.ps1`
- `scripts/github/configure-local.ps1`
- `.githooks/pre-commit`
- `.githooks/pre-push`
- `tests/task-worktree-regressions.ps1`
- `docs/github-workflow.md`
- `docs/handoff.md`
- `tasks/T-163-canonical-portable-hooks.md`

## Приёмка

- `scripts/github/install-portable-hooks.ps1` снимает `core.hooksPath` и устанавливает fail-closed переносимые shims (`pre-commit`, `pre-push`, `pre-auto-gc`) в общий `<git-common-dir>/hooks/` без абсолютных путей в `.git/config` и самих shims; режим `-VerifyOnly` проверяет снятый `core.hooksPath`, отсутствие reparse points и точное содержимое всех трёх shims.
- `scripts/github/configure-local.ps1` принимает опциональный `-RepositoryRoot` и при полной настройке вызывает `install-portable-hooks.ps1`, сохраняя проверку обоих URL `origin` и worktree-scoped Git identity.
- Каждый portable shim динамически находит канонический worktree `refs/heads/main` через `git worktree list --porcelain` (либо primary non-bare worktree при отсутствии bare-admin), отклоняет reparse/symlink на `.githooks` и целевом файле hook, и делегирует исполнение через `exec /bin/sh` fail-closed.
- `.githooks/pre-commit` и `.githooks/pre-push` запускают канонические gate-скрипты (`verify-git-hook-context.ps1`, `task-worktree-audit.ps1`, `verify-git-identity.ps1`, `configure-local.ps1`) относительно собственного `$gate_root`, передавая `-RepositoryRoot "$repo_root"` целевого worktree (с fallback `-QuarantineConfigPath "$gate_root/config/worktree-quarantine.json"`, если в старом worktree файл отсутствует), при этом `verify-task-scope.ps1` и `quality-gate.ps1` в `pre-push` продолжают проверять целевой `$repo_root`.
- Регрессии в `tests/task-worktree-regressions.ps1` доказывают: (1) worktree `T-013` на старом коммите без `.githooks/` и `scripts/` блокируется и на `git commit`, и на `git push`; (2) переносимые shims продолжают работать после переноса каталога репозитория в новый путь и `git worktree repair` без переустановки.
