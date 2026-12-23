# T-424 — Wave 6: Monolith Decomposition & Release 1.0.0-v3.23

Статус: merged

## Зона файлов

- `tasks/T-424-wave6-monolith-decomposition-and-release-v323.md`
- `tasks/INDEX.md`
- `scripts/df.ps1`
- `scripts/lib/DfCliHelpers.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/build-desktop-installer.ps1`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/capabilities.json`
- `control-center/test/operator-desk-wave2.test.mjs`
- `config/architecture-budget.json`
- `config/capability-map.json`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/ТЗ.md`
- `spec/СОСТОЯНИЕ.md`
- `tests/df-architecture-checks.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-factory-regressions.ps1`

## Приёмка

- Декомпозиция `scripts/df.ps1` (`3656 -> 3111` LOC) с вынесением helper-функций в [scripts/lib/DfCliHelpers.psm1](../scripts/lib/DfCliHelpers.psm1) (`574` LOC < `1500`).
- Декомпозиция `control-center/src/ui/app.mjs` (`3202 -> 2992` LOC) с вынесением рендера модальных окон в [control-center/src/ui/views/app-modals.mjs](../control-center/src/ui/views/app-modals.mjs) (`211` LOC < `1500`).
- Потолки в `config/architecture-budget.json` снижены (`3740 -> 3190` и `3290 -> 3075`), что проверено в `tests/df-architecture-checks.ps1` и `scripts/verify-architecture-budget.ps1`.
- Продуктовая версия `1.0.0-v3.23` синхронизирована во всех компонентах (`df`, `df-mcp`, `DF Control Center`, `build-desktop-installer`, `capability-map`, `CHANGELOG`, `README`, `docs/handoff`, `spec/*`), подтверждена через `df doctor -Release`, `control-center` (`243/243` + `AT-DS-11`), `df-cli-regressions`, `df-docs-and-gc-regressions` и hosted `quality-gate`.
