# T-431 — Wave 8: decompose df.ps1, KbIndex.psm1, telemetry-collector.mjs, and state-machine.mjs

Статус: merged

## Зона файлов

- `tasks/T-431-wave8-monolith-decomposition.md`
- `tasks/INDEX.md`
- `scripts/df.ps1`
- `scripts/lib/DfCliDeskOrch.ps1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbIndexInbox.ps1`
- `scripts/lib/ProjectFactory.psm1`
- `tests/df-factory-regressions.ps1`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/telemetry-providers-extra.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/ledger/state-machine-helpers.mjs`
- `config/architecture-budget.json`
- `tests/df-architecture-checks.ps1`

## Приёмка

- Из `scripts/df.ps1` (`3111 → 2629` LOC) выделены обработчики `orch`/`desk` в [scripts/lib/DfCliDeskOrch.ps1](../scripts/lib/DfCliDeskOrch.ps1) (`491` LOC); потолок снижен `3190 → 2710`.
- Из `scripts/lib/KbIndex.psm1` (`2908 → 2526` LOC) выделены inbox/bitemporal/OptMem/freshness-radar в [scripts/lib/KbIndexInbox.ps1](../scripts/lib/KbIndexInbox.ps1) (`385` LOC); потолок снижен `2990 → 2610`.
- Из `control-center/src/core/telemetry-collector.mjs` (`2436 → 1950` LOC) выделены `GrokBot`/`DeepSeekHarness`/`Cursor` в [control-center/src/core/telemetry-providers-extra.mjs](../control-center/src/core/telemetry-providers-extra.mjs) (`510` LOC); потолок снижен `2520 → 2030`.
- Из `orchestrator/src/ledger/state-machine.mjs` (`2375 → 2272` LOC) выделены pure path/write-set/boot/process helpers в [orchestrator/src/ledger/state-machine-helpers.mjs](../orchestrator/src/ledger/state-machine-helpers.mjs) (`116` LOC); потолок снижен `2460 → 2355`.
- В `tests/df-architecture-checks.ps1` добавлены проверки Волны 8. Все целевые тесты, `verify-architecture-budget.ps1`, `verify-studio-registry.ps1`, `orchestrator`, `control-center` и `quality-gate.ps1` проходят.
