# T-181 — Wire all 29 regression suites and parallelize quality-gate execution

Статус: done

## Зона файлов

- `scripts/quality-gate.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-181-parallel-full-quality-gate.md`

## Приёмка

- `scripts/quality-gate.ps1` проверяет синтаксис как `.ps1`, так и модулей `.psm1` (включая `scripts/lib/*.psm1`) и подключает все 29 наборов `tests/*-regressions.ps1`.
- Все 27 независимых наборов выполняются параллельно с ограничением `-MaxParallel` (до 4 воркеров) через `Invoke-RegressionSuitePool` с асинхронным чтением stdout/stderr, таймаутом и fail-closed обработкой ошибок.
- `tests/df-cli-regressions.ps1` работает стабильно как локально в linked worktrees, так и на single-checkout CI-раннере (`-BaseRef HEAD~1` и проверка linked-worktree перечисления на изолированной bare+worktree фикстуре).
- `tests/quality-gate-regressions.ps1` содержит инвариант на подключение каждого `*-regressions.ps1` файла из `tests/`, проверку охвата `.psm1` и обновлённый SHA-256 эталон `scripts/quality-gate.ps1`.
- Локальный и hosted `quality-gate` проходят все проверки с кодом `0`.
