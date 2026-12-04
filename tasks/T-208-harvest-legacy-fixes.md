# T-208: Перенос полезных микро-фиксов из закрываемых старых PR

Задача: T-208
Статус: done
Ветка: task/T-208-harvest-legacy-fixes
Владелец: owner
Исполнитель: Antigravity

## Цель
Аккуратно перенести 6 проверенных неконфликтующих исправлений из старых открытых PR (`#53`, `#73`, `#74`, `#129`, `#139`, `#140`) поверх актуального `main` перед закрытием хвоста legacy-PR и очисткой устаревших worktrees.

## Зона файлов
- `tasks/T-208-harvest-legacy-fixes.md`
- `scripts/github/configure-local.ps1`
- `scripts/github/verify-settings.ps1`
- `scripts/verify-runtime.ps1`
- `scripts/verify-task-scope.ps1`
- `scripts/lib/GitIdentity.psm1`
- `scripts/verify-git-identity.ps1`
- `.githooks/pre-push`
- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tests/git-identity-regressions.ps1`
- `tests/project-viewer-regressions.ps1`

## Приёмка
- `Resolve-Path -LiteralPath` используется в корневых резолверах `configure-local.ps1`, `verify-settings.ps1`, `verify-runtime.ps1`, `verify-task-scope.ps1` (идея PR `#53`).
- `Assert-GitCommitIdentity` передаёт `--` в `git show -s` для отделения SHA от имени файла (идея PR `#73`), покрыто в `tests/git-identity-regressions.ps1`.
- `verify-git-identity.ps1` и `.githooks/pre-push` сверяют точный `-RemoteUrl` и все fetch/push URL для `origin` (идея PR `#74`).
- `project-viewer.ps1` подавляет автоматическое `action` для статуса `completed` и вычисляет `weightedProgress.localDate` в часовом поясе проекта (идеи PR `#129`, `#140`), покрыто в `tests/project-viewer-regressions.ps1`.
- `project-viewer.html` корректно подписывает смету без даты среза (`Дата среза не указана`) и использует `localDate` для сводки готовности (идеи PR `#139`, `#140`).
- `node --check`, `git-identity`, `task-scope`, `task-worktree`, `project-viewer`, `project-viewer-ui`, `df gate -Quick` и `df doctor -Release` проходят без ошибок.
