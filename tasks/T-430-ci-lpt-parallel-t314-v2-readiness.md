# T-430 — Tune quality-gate LPT/parallelism, close merged T-314 card, and add v2.0 readiness report

Статус: merged

## Зона файлов

- `tasks/T-430-ci-lpt-parallel-t314-v2-readiness.md`
- `tasks/T-314-token-craft-panel-summary.md`
- `tasks/INDEX.md`
- `scripts/quality-gate.ps1`
- `scripts/verify-v2-readiness.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- В [scripts/quality-gate.ps1](../scripts/quality-gate.ps1) потолок `MaxParallel` по умолчанию поднят с `4` до `Min(8, ProcessorCount)` (ускоряет локальный `pre-push` на многоядерных машинах при сохранении `4` на hosted 4-ядерных раннерах), а список `$parallelSuites` переупорядочен в фактический LPT-порядок по замерам hosted run `50379380285` (`df-cli-regressions.ps1` первым).
- Добавлен read-only верификатор [scripts/verify-v2-readiness.ps1](../scripts/verify-v2-readiness.ps1) (встроен в `quality-gate.ps1`), проверяющий fail-closed барьеры `v2.0` (`7-fixture-fail-closed`, `honest-tristate` Token Craft, `ADR-01` калибровку и `DRAFT / NOT READY` границы).
- Закрыта слитая ранее карточка [tasks/T-314-token-craft-panel-summary.md](T-314-token-craft-panel-summary.md) (`fba0646`, PR `#298`: `ready_for_review → merged`), пересобран `tasks/INDEX.md`.
- В [tests/quality-gate-regressions.ps1](../tests/quality-gate-regressions.ps1) добавлены регрессионные проверки на `MaxParallel=8`, порядок LPT и `verify-v2-readiness.ps1`.
