# T-241 — Закрыть защищённый контур Control Plane, Privacy-сканер, CI и Quarantine Config

Статус: in_progress

## Цель

Закрыть подтверждённые находки Контура `A0` в защищённых путях (`CTRL-03`):
- изоляция временных каталогов и ограниченные повторы очистки в `scripts/quality-gate.ps1` (`A30-P2-02`, `A03-07`);
- расширение `$msysPathPattern` и ограничение исключения HTTP-глаголов в `tests/quality-gate-regressions.ps1` (`A30-P2-03`);
- отмена параллельных прогонов только на `pull_request` (не `push` в `main`) в `.github/workflows/quality-gate.yml` (`A30-P2-04`);
- проверка `ProcessArchitecture` X64 в `scripts/verify-runtime.ps1` (`A30-P3-04`);
- `Resolve-Path -LiteralPath` в 2 сьютах (`A30-P1-15`) и выравнивание `#Requires -Version 7.6`;
- конфигурируемый список `readOnlyRecoveryBranches` в `config/worktree-quarantine.json` + `scripts/task-worktree-audit.ps1` (`CFG-02`);
- свёртывание устаревшего `specification-system/tz_state.md` в тонкую ссылку на `spec/СОСТОЯНИЕ.md` (`A30-P3-03`) и правка заголовка `tasks/T-010-*.md` (`DOC-05`).

## Зона файлов

- `.github/workflows/quality-gate.yml`
- `config/worktree-quarantine.json`
- `scripts/quality-gate.ps1`
- `scripts/task-worktree-audit.ps1`
- `scripts/verify-runtime.ps1`
- `specification-system/tz_state.md`
- `tasks/T-010-align-project-and-portfolio-kb-scope.md`
- `tasks/T-241-control-plane-gate-ci-quarantine.md`
- `tests/git-identity-regressions.ps1`
- `tests/ide-cache-regressions.ps1`
- `tests/pr-merge-result-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/task-worktree-regressions.ps1`

## Приёмка

- `scripts/verify-runtime.ps1` проходит в режиме `developer` и проверяет `OSArchitecture` + `ProcessArchitecture` X64.
- Все 8 релевантных регрессий (`quality-gate-regressions`, `task-worktree-regressions`, `pr-merge-result-regressions`, `ide-cache-regressions`, `git-identity-regressions`, `task-scope-regressions`, `df-docs-and-gc-regressions`) и полный `pre-push` `quality-gate.ps1` (вкл. `actionlint` и `gitleaks`) проходят с `exit 0`.
- `verify-task-scope.ps1 -TaskId T-241` проходит на 13/13 путях без путей хоста.

## TaskPacket

- req_id: A30-P2-02, A30-P2-03, A30-P2-04, A30-P1-15, A30-P3-03, A30-P3-04, DOC-05, CFG-02, A03-07
