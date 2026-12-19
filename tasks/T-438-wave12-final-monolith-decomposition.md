# T-438 — Wave 12: drop final 6 code monoliths below 1500 LOC (7 -> 1 ratchet)

Статус: merged

## Зона файлов

- `tasks/T-438-wave12-final-monolith-decomposition.md`
- `tasks/INDEX.md`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `scripts/lib/OperatorDesk.psm1`
- `scripts/lib/OperatorDeskDispatch.ps1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbIndexStorage.ps1`
- `scripts/lib/KbIndexFederation.ps1`
- `scripts/df.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/test/cross-ide-handoff.test.mjs`
- `control-center/test/todo-planner.test.mjs`
- `scripts/lib/ProjectFactory.psm1`
- `tests/df-factory-regressions.ps1`
- `config/architecture-budget.json`
- `tests/df-architecture-checks.ps1`

## Приёмка

- Все 6 оставшихся код-монолитов выведены строго ниже `1500` LOC и удалены из `monolithRatchetMaxLines` (`7 → 1` храповик; единственным исключением остаётся однофайловый `scripts/project-viewer.html`, т. к. `quality-gate.yml`, `quality-gate.ps1` и `project-viewer-ui-regressions.ps1` проверяют встроенные `<style/script nonce="{{CSP_NONCE}}">`):
  - `scripts/lib/DfMcp.psm1` (`2051 → 1227` LOC) → `scripts/lib/DfMcpToolCall.ps1` (`829` LOC; `Get-McpToolDefinitions` сохранён в `DfMcp.psm1` для `verify-studio-registry.ps1`).
  - `scripts/lib/OperatorDesk.psm1` (`2267 → 1290` LOC) → `scripts/lib/OperatorDeskDispatch.ps1` (`982` LOC).
  - `scripts/lib/KbIndex.psm1` (`2526 → 1267` LOC) → `scripts/lib/KbIndexStorage.ps1` (`361` LOC) + `scripts/lib/KbIndexFederation.ps1` (`908` LOC, оба добавлены в `$inputs` / `$sourceInputs`).
  - `scripts/df.ps1` (`2629 → 1481` LOC) → `scripts/lib/DfCliCommands.ps1` (`1157` LOC; `$dfCommandNames`, `doctor` и `task` сохранены в `df.ps1`).
  - `orchestrator/src/ledger/state-machine.mjs` (`2272 → 1466` LOC) → `orchestrator/src/ledger/state-machine-lifecycle.mjs` (`829` LOC).
  - `control-center/src/ui/app.mjs` (`2577 → 1422` LOC) → `control-center/src/ui/views/app-click-handler.mjs` (`1210` LOC).
- `tests/df-architecture-checks.ps1` обновлён на `ratchetCount -eq 1` с проверками Волны 12.
- `control-center/test/cross-ide-handoff.test.mjs` проверяет обработчик `cem-toggle` в `app-click-handler.mjs`; `control-center/test/todo-planner.test.mjs` читает `app.mjs` и `views/app-click-handler.mjs`.
