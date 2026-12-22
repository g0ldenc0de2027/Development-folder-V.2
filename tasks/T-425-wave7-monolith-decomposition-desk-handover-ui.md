# T-425 — Wave 7: Decompose OperatorDesk, ProjectHandover, and Control Center UI

Статус: merged

## Зона файлов

- `tasks/T-425-wave7-monolith-decomposition-desk-handover-ui.md`
- `tasks/INDEX.md`
- `scripts/lib/OperatorDesk.psm1`
- `scripts/lib/OperatorDeskCore.ps1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/HandoverDocuments.ps1`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/app-todo-actions.mjs`
- `config/architecture-budget.json`
- `tests/df-architecture-checks.ps1`

## Приёмка

- Декомпозиция `scripts/lib/OperatorDesk.psm1` (`3477 -> 2683` LOC) с вынесением базовых утилит, lock/data-root валидации и schema-проверок в [scripts/lib/OperatorDeskCore.ps1](../scripts/lib/OperatorDeskCore.ps1) (`798` LOC < `1500`).
- Декомпозиция `scripts/lib/ProjectHandover.psm1` (`3096 -> 2578` LOC) с вынесением генераторов UAT/Release Notes/RETIRED/Dossier в [scripts/lib/HandoverDocuments.ps1](../scripts/lib/HandoverDocuments.ps1) (`523` LOC < `1500`).
- Декомпозиция `control-center/src/ui/app.mjs` (`2992 -> 2577` LOC) с вынесением обработчиков To-Do Planner (`todo-*`) в [control-center/src/ui/views/app-todo-actions.mjs](../control-center/src/ui/views/app-todo-actions.mjs) (`437` LOC < `1500`).
- Снижение потолков в `config/architecture-budget.json` (`OperatorDesk.psm1`: `3560 -> 2765`, `ProjectHandover.psm1`: `3180 -> 2660`, `app.mjs`: `3075 -> 2660`), подтверждено тестами `verify-architecture-budget`, `df-architecture-checks`, `df-desk-checks`, `df-handover-regressions`, `df-signing-checks`, `orch-isolation-and-delivery`, `control-center` (`243/243` + `AT-DS-11`) и hosted `quality-gate`.
