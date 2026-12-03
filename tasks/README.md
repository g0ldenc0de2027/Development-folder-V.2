# Task workflow

Автоматизация базового task lifecycle реализована в едином CLI `scripts/df.ps1` (`df task new|list|scope|audit|gc`). До начала каждой задачи обязательна исполняемая проверка всех зарегистрированных worktree:

1. Из чистого linked worktree запустить `pwsh -NoLogo -NoProfile -File scripts/df.ps1 task audit` (или `scripts/task-worktree-audit.ps1 -Mode Audit`); продолжать только при exit 0. Затем обновить `origin/main` и сверить базу.
2. Создать изолированный worktree и ветку `task/T-NNN` или `task/T-NNN-<lowercase-hyphenated-slug>` от `origin/main` через `pwsh -NoLogo -NoProfile -File scripts/df.ps1 task new -TaskId T-NNN -Slug <slug>` (автоматически включает `core.autocrlf=false`, настраивает worktree-identity и создаёт шаблон карточки).
3. До изменений записать scope файлов и критерии приемки.
4. Hook автоматически сверяет все committed пути от origin/main с разделом `Зона файлов` единственной карточки задачи и требует чистое дерево; авторитетность scope карточки остаётся предметом review владельца. В зоне указываются точные пути относительно корня репозитория. Шаблоны `*` и `?` отклоняются.
5. Не размещать параллельные задачи в одном worktree.
6. Перед публикацией убедиться, что нет незакоммиченных файлов и SHA соответствует проверенному diff.
7. Открыть PR. Merge разрешен только при live-enforced `quality-gate` для точных текущих head/base SHA, отсутствии unresolved threads, принятом scope и независимом review на текущем head SHA.
8. После завершения убрать только свой чистый worktree (через `git worktree remove` или `df task gc -IncludeMergedWorktrees`).

Проверка PR, ревью и подтверждение merge владельцем остаются явным контрольным ручным шагом согласно `docs/github-workflow.md`.

Тесты с синтетическими Git-фикстурами используют уникальный TempRoot вне всех worktree и bare-репозиториев. Проверяйте это до создания фикстур; не размещайте Git-фикстуры в проекте или его temp-каталоге.

## Fail-closed local gates

Аудит использует один снимок Git status на рабочее дерево. Для каждого дочернего Git предусмотрено до 30 секунд ожидания и ещё до одной секунды на завершение чтения stdout и stderr. Таймаут блокирует операцию.

pre-commit повторно проверяет все зарегистрированные worktree и допускает только staged изменения текущей задачи. pre-push требует чистое текущее дерево и повторяет глобальную проверку. Любой dirty соседний worktree, untracked путь, missing/prunable worktree, task ID mismatch или ignored .vs блокирует операцию. Автоматических reset, clean, stash и удаления нет.

T-013 был сохранён как read-only source snapshot; его raw-байты архивированы отдельно, а исходная ветка и commits не переписаны. Новую работу в T-013 не вести.

После прерывания не открывать новую задачу поверх оставленных изменений. Сохранить задачу, ветку, HEAD, исходный status, пути, проверки и следующий шаг в handoff; затем возобновить прежний worktree или оформить отдельную recovery-задачу. Локальные hooks можно обойти или изменить; они не являются абсолютной границей безопасности.
