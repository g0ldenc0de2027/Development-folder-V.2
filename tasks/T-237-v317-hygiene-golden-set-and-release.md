# T-237 — Studio OS V3.17 Hygiene, Golden Specs, Capability Map, Task Index, and Release 1.0.0-v3.17

Статус: done

## Зона файлов

- `tasks/T-237-v317-hygiene-golden-set-and-release.md`
- `tasks/INDEX.md`
- `config/capability-map.json`
- `README.md`
- `CHANGELOG.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/handoff.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/fixtures/spec-golden/lite-clean.md`
- `tests/fixtures/spec-golden/standard-valid.md`
- `tests/fixtures/spec-golden/full-negative-ambiguous.md`

## Приёмка

- `F1`: Устранена рассинхронизация счётчиков Dual-KB в `README.md` (`24/7` -> `26/9`), добавлена проверка паритета в `tests/df-docs-and-gc-regressions.ps1`.
- `F2/F3`: Создана декларативная карта `config/capability-map.json` с разделением Layer A (`READY`) и v2.0 (`DRAFT / NOT READY`) и явным уточнением `P1–P12` как `specification workflows`.
- `F6`: В `scripts/df.ps1` (`Resolve-ProjectContext` / `Assert-NotBareAdminRoot`) добавлена fail-closed диагностика `DF_ADMIN_ROOT_NOT_WORKTREE` при попытке запуска worktree-команд в bare админ-корне.
- `F8`: Реализована команда `df task index [-Write] [-DryRun] [-Json]` и сгенерирован канонический индекс `tasks/INDEX.md`.
- `F10`: Документирован локальный индекс `.index/` и правила его перестройки/очистки в `docs/handoff.md` и руководствах `docs/studio-v3-guide.{ru,en}.md`.
- `F12`: Добавлен золотой набор спеки `tests/fixtures/spec-golden/` (`lite-clean.md`, `standard-valid.md`, `full-negative-ambiguous.md`) и регрессия на них.
- Синхронизирована версия **`1.0.0-v3.17`** (`df.ps1`, `DfMcp.psm1`, `CHANGELOG.md`, `README.md`, `spec/СОСТОЯНИЕ.md`, `docs/*`, `tests/*`), пройдены `df doctor -Release -Json`, `kb.ps1 check`, аудит области/worktree и полный набор регрессий `tests/` без единого падения.
