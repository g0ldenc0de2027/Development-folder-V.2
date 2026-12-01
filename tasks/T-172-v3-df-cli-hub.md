# T-172 — Единый портативный CLI-хаб `df` для контуров V3 (`V3 Stage 2 Phase 1`)

Статус: in_progress
Источник: Вариант 2 / V3 Фаза 1 (переход к Personal Software Studio OS).

## Зона файлов

- `scripts/df.ps1`
- `scripts/df.cmd`
- `tests/df-cli-regressions.ps1`
- `tasks/T-172-v3-df-cli-hub.md`

## Приёмка

- Реализована единая точка входа `scripts/df.ps1` и лаунчер `scripts/df.cmd` с командами `help`, `version`, `doctor`, `task` (`new`, `list`, `scope`, `audit`), `kb`, `gate` (`-Quick` / `-Full`), `pr` (`status`, `preflight`) и `viewer` (`start`, `sync`).
- Подкоманда `df task new` валидирует `TaskId` и `Slug`, проверяет отсутствие конфликтов, создаёт linked worktree `.worktrees/<TaskId>`, применяет `config.worktree` (`core.bare false` и политику `commitIdentity`), проверяет `rev-parse --is-inside-work-tree` и формирует стартовую карточку `tasks/<TaskId>-<Slug>.md` в UTF-8 без BOM с LF; поддерживается `-DryRun` и `-Json`.
- Все неизвестные команды и некорректные аргументы завершаются `fail-closed` с ненулевым кодом возврата; дочерний `git` изолирован от унаследованных переменных `GIT_*`.
- Регрессионный набор `tests/df-cli-regressions.ps1` и `tests/quality-gate-regressions.ps1` пройдены локально и в CI.
