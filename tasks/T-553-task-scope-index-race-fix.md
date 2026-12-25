# T-553 — Wave 4: Fix Parallel Git Index Stat-Cache Race in `tests/task-scope-regressions.ps1` (`IMP-0062` / `IMP-0064`)

- **Статус**: `done`
- **Ветка**: `task/T-553-task-scope-index-race-fix`
- **Цель**: Устранить первопричину ложного падения `tests/task-scope-regressions.ps1` при параллельном прогоне `quality-gate.ps1` (`IMP-0062`, `IMP-0064`): `Get-SourceGitState` хешировал сырой файл `.git/index`, байты которого меняются при обновлении stat-кэша соседними `git status`.

## Зона файлов

- `tasks/T-553-task-scope-index-race-fix.md`
- `tasks/INDEX.md`
- `tests/task-scope-regressions.ps1`

## Критерии приёмки

- [x] Добавлена функция `Get-CanonicalIndexSha256`, вычисляющая SHA-256 по `git --no-optional-locks ls-files --stage` (строго режим, blob-SHA, stage и путь каждого файла).
- [x] `Get-SourceGitState` использует `--no-optional-locks status --porcelain=v1 --untracked-files=all` и `Get-CanonicalIndexSha256`.
- [x] Добавлен регрессионный кейс #20: `update-index --really-refresh` не меняет канонический хеш, а реальное `git add` нового файла гарантированно меняет его (после чего откатывается).
- [x] `tests/task-scope-regressions.ps1` проходит `20 passed, 0 failed`, `quality-gate.ps1` и Hosted CI зелёные.
