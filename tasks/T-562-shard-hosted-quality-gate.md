# T-562 — Shard Hosted CI `quality-gate` Across 4 Parallel Runners

- **Статус**: `done`
- **Ветка**: `task/T-562-shard-hosted-quality-gate`
- **Цель**: Ускорить Hosted CI `quality-gate` с ~17 минут до ~5–6 минут без потери ни одного теста и без изменения обязательных имён проверок GitHub ruleset (`quality-gate`, `control-center-ci`). Реализовать fail-closed шардирование пула из 38 PowerShell-сьютов (Snake/Zig-Zag LPT) в `scripts/quality-gate.ps1` (`-SuitesOnly`, `-SkipRegressionSuites`, `-SuiteShardIndex`, `-SuiteShardTotal`), разбить `.github/workflows/quality-gate.yml` на `quality-gate-core` + 4×`quality-gate-suites` + лёгкий агрегатор `quality-gate` и покрыть инварианты регрессионными проверками в `tests/quality-gate-regressions.ps1`.

## Зона файлов

- `tasks/T-562-shard-hosted-quality-gate.md`
- `tasks/INDEX.md`
- `scripts/quality-gate.ps1`
- `.github/workflows/quality-gate.yml`
- `tests/quality-gate-regressions.ps1`
- `tests/df-factory-regressions.ps1`

## Критерии приёмки

- [x] `scripts/quality-gate.ps1` поддерживает `-SuiteShardIndex`, `-SuiteShardTotal`, `-SuitesOnly`, `-SkipRegressionSuites` с fail-closed валидацией и Snake/Zig-Zag LPT разбиением `Select-RegressionSuiteShard`.
- [x] Дефолтный вызов `scripts/quality-gate.ps1` (локальный и pre-push) сохраняет 100% прежнего поведения.
- [x] `.github/workflows/quality-gate.yml` запускает `quality-gate-core` (`-SkipRegressionSuites`), `quality-gate-suites (1..4/4)` (`-SuitesOnly -SuiteShardTotal 4`) параллельно и лёгкий агрегатор `quality-gate` (`needs: [quality-gate-core, quality-gate-suites]`, логирует `PR_HEAD_SHA`/`PR_BASE_SHA`/`EVENT_TEST_SHA`).
- [x] Все существующие инварианты (`quality-gate-regressions.ps1`, `pr-merge-result-regressions.ps1`, `df-layer-boundary-checks.ps1`, `scripts/local-ci/runtime.test.mjs`, `actionlint`) и новые проверки `T-562` проходят.
- [x] Локальные проверки `-SkipRegressionSuites`, `-SuitesOnly -SuiteShardIndex 4 -SuiteShardTotal 4` и полный `quality-gate.ps1` зелёные.
- [x] Реальное время Hosted CI на PR `T-562` измерено и зафиксировано в отчёте (ускорение относительно `17m26s`).
