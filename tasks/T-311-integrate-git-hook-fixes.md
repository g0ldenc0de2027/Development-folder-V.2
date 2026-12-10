# T-311 — Совместная проверка исправлений Git-хуков

Статус: in_progress

## Зона файлов

- `.githooks/commit-msg`
- `.githooks/pre-commit`
- `.githooks/pre-push`
- `docs/github-workflow.md`
- `docs/handoff.md`
- `scripts/github/configure-local.ps1`
- `scripts/github/install-portable-hooks.ps1`
- `scripts/lib/GitIdentity.psm1`
- `scripts/scan-git-objects.ps1`
- `scripts/task-worktree-audit.ps1`
- `scripts/verify-tracked-eol.ps1`
- `tests/git-identity-regressions.ps1`
- `tests/git-object-secret-scan-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/task-worktree-regressions.ps1`
- `tasks/T-311-integrate-git-hook-fixes.md`

## Приёмка

Проверить совместимость исправлений из `b782608` (T-301), `344eada` (T-302) и `49741d7` (T-310) на общей базе `1bd3683`. Условия: совместная работа commit-msg, сканирования индекса и проверки quarantine refs, прежние регрессии и полный локальный quality gate. Исходные карточки и ветки продолжают хранить индивидуальные доказательства.

Для REPO-SEC-04 проверить, что `-VerifyOnly` отклоняет действующую настройку `core.hooksPath` и любое байтовое расхождение диспетчера. При явном доверенном SHA проверить четыре канонических хука на ветке main. Сценарии приёмки используют отдельный синтетический репозиторий.

Для REPO-SEC-18 `pre-commit` применяет действующую матрицу из канонической копии сразу после проверки контекста Git. Проверка отказа выполняется обычным `git commit` с копией политики, которая исключает текущую среду. При отказе HEAD остаётся прежним. При исходной политике проходят обычный коммит, `git commit -a` и коммит по пути.

Обычный `pre-push` должен прерывать отправку при отказе проверки целостности как до тестов, так и после них. Обе проверки используют опубликованный SHA из штатной проверки Git-идентичности и канониальный worktree того же репозитория. Сценарий первичной публикации в пустой репозиторий сохраняет свой отдельный контроль.

## Проверка REPO-SEC-18

На Windows 11 26H2 и PowerShell 7.6.11 исходный хук позволил обычный git commit при исключающей текущую среду политике в синтетическом репозитории. После правки тот же сценарий вернул ненулевой код, диагностику политики и прежний HEAD. Прошли 35 проверок worktree, 45 проверок Git-идентичности, 37 проверок сканирования Git-объектов и shell-синтаксис pre-commit.
