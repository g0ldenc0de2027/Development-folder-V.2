# T-592 — Wave C: Progressive Memory, Branching Cockpit Lifecycle & Durable Workflow Primitives

- **Статус**: done
- **Ветка**: `task/T-592-wave-c-memory-cockpit-durable`
- **Цель**: Внедрить Wave 7 / Волна C (clean-room реализации): 3-шаговый `ProgressiveMemorySearch` (`index -> timeline -> fetch`, `DF-MEM-16`), компактные проекции с non-fatal relation hydration и пробросом `CANCELLED` (`DF-MEM-17`), retry-safe dry-run/apply owner repair (`DF-OBS-34`, `AP-100`), строгий валидатор observation-событий без неизвестных ключей (`AP-099`), hybrid-to-keyword pagination reducer с reset `offset=0` (`DF-UI-24`), branching tree summary по общему предку (`DF-AGT-47`), stage-before-teardown lifecycle с дедупликацией диагностик (`DF-AGT-48`, `AP-101`), epoch+BigInt WS status cursor и браузер-безопасный `createEpochTransportCursor` с dual `outage.since`/`outage.graceFrom` и защитой от stale probe (`DF-UI-25`, `AP-102`), 3-state `AgentSeed` (`DF-AGT-49`), детерминированный `childWorkflowId` и replay-safe enqueue с `null` detach (`DF-OBS-35`, `AP-103`), а также SSE evaluator `COMMAND_STREAM_INCOMPLETE` и буквальный env-сериализатор (`DF-AGT-43`, `AP-092`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/wave-c-cockpit-durable.mjs`
- `control-center/src/core/wave-c-progressive-memory.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/test/t592-wave-c-memory-cockpit-durable.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-592-wave-c-memory-cockpit-durable.md`

## Проверка

- `npm --prefix control-center run ds:generate && npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build`
- `node --test control-center/test/t592-wave-c-memory-cockpit-durable.test.mjs control-center/test/architecture-guards.test.mjs control-center/test/no-shelfware-audit.test.mjs`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
