# T-397 — Close T-396 card, refresh tasks/INDEX.md, and integrate verified fixes from T-319/321/323/324/339/381/382

Статус: in_progress

## Зона файлов

- `.github/workflows/quality-gate.yml`
- `docs/development.md`
- `docs/github-workflow.md`
- `docs/handoff.md`
- `docs/roadmap.md`
- `docs/rules-coverage.md`
- `scripts/df.ps1`
- `scripts/github/download-ci-powershell.ps1`
- `scripts/github/install-portable-hooks.ps1`
- `scripts/quality-gate.ps1`
- `tasks/INDEX.md`
- `tasks/T-395-p3-close-wave-cards-and-sync-index.md`
- `tasks/T-396-cem-m1-cross-ide-manual-handoff.md`
- `tasks/T-397-close-t396-and-integrate-legacy-fixes.md`
- `tests/ci-powershell-download-fixture.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-e2e-blackbox-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/task-worktree-regressions.ps1`

## Приёмка

- Карточки `T-395` и `T-396` переведены в `Статус: merged`, реестр `tasks/INDEX.md` пересобран (`df task audit` -> `staleCount: 0`).
- Перенесены и согласованы с `main` (`T-393`/`T-396`) исправления и тесты из 6 одиночных локальных веток (`T-319`, `T-321`, `T-323`, `T-324`, `T-381`, `T-382`) и верхний фикс парсера статусов `Get-DfTaskCardStatus` из `T-339` (`b0ad985`).
- Пройдены `verify-tracked-eol.ps1`, `quality-gate-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `df-e2e-blackbox-regressions.ps1 -ObserveFirstGoTest`, `df-cli-regressions.ps1`, `task-worktree-regressions.ps1`, `df task audit` (`staleCount: 0`) и `verify-task-scope.ps1` (`20/20`).
