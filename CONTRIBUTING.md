# Contributing to Development Folder V2 / Studio OS V3

- Обязательные инженерные правила и приоритеты зафиксированы в `AGENTS.md` и `rules/RULES.md`.
- Каждая задача выполняется в выделенном linked worktree (`df task new -TaskId T-NNN -Slug <slug>`) строго в рамках списка файлов карточки `tasks/T-NNN-*.md`.
- До коммита и публикации выполните быстрый и полный контуры проверок:
  - `pwsh -NoProfile -File scripts/df.ps1 gate -Quick`
  - `pwsh -NoProfile -File scripts/df.ps1 task scope -TaskId T-NNN`
  - `pwsh -NoProfile -File scripts/quality-gate.ps1`
- Запрещено добавлять секреты, токены, локальные пути хоста и личные email-адреса.
- Прямой push в `main` закрыт; все изменения проходят через Pull Request, зелёный `quality-gate` и `scripts/github/merge-reviewed-pr.ps1`.
