# T-196 — Order quality-gate parallel regression suites in LPT order

Статус: in_progress

## Зона файлов

- `tasks/T-196-quality-gate-lpt-order.md`
- `scripts/quality-gate.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- В `scripts/quality-gate.ps1` все 28 параллельных регрессионных наборов и их аргументы сохранены без потерь и упорядочены по убыванию наблюдаемого времени выполнения (Longest-Processing-Time-First, LPT) для минимизации хвостовой задержки при `MaxParallel=4`.
- `tests/quality-gate-regressions.ps1`, `df gate -Quick`, `df doctor -Release` и полный pre-push `quality-gate` пройдены без ошибок.
