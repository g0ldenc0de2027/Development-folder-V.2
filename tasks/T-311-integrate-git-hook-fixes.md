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

Обычный `pre-push` должен прерывать отправку при отказе проверки целостности как до тестов, так и после них. Обе проверки используют опубликованный SHA из штатной проверки Git-идентичности и канониальный worktree того же репозитория. Сценарий первичной публикации в пустой репозиторий сохраняет свой отдельный контроль.
