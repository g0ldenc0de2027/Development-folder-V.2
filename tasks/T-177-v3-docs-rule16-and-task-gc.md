# T-177 — V3 Phase 5: df task gc, Rule 16 RU/EN Studio guides and state sync

Статус: in_progress

## Зона файлов

- `tasks/T-177-v3-docs-rule16-and-task-gc.md`
- `scripts/df.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- Реализована подкоманда `df task gc` (`-BaseRef`, `-DryRun`, `-Json`): удаляет через безопасный `git branch -d` исключительно влитые ветки `task/*` без активных worktrees, безусловно сохраняя карантинные ветки (`config/worktree-quarantine.json`, `T-013`), ветки с открытыми worktrees и неслитые ветки.
- Созданы паритетные руководства пользователя RU/EN (`docs/studio-v3-guide.ru.md` и `docs/studio-v3-guide.en.md`) по Правилу 16 со всеми 7 разделами и документацией всех 14 команд `df`.
- Обновлены `docs/handoff.md` (с сохранением живых ссылок и без замороженных SHA/PR-статусов) и `spec/СОСТОЯНИЕ.md` (`Допуск V3 T-172..T-177`).
- Все 11 наборов регрессий (`df-docs-and-gc`, `df-cli`, `df-deps`, `project-viewer-ui`, `project-viewer`, `df-handover`, `df-backup`, `df-mcp`, `df-factory`, `kb2`, `quality-gate`) проходят с кодом `0`.
