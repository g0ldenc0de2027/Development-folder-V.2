# T-610 — Wave S6: FinOps Governance, Multi-AI Continuity Contracts & Declarative Adapter Manifests

- **Статус**: done
- **Ветка**: `task/T-610-wave-s6-finops-continuity-manifests`
- **Цель**: Закрыть 3 открытые P1-задачи бэклога DF V.2 (`IMP-0099`, `IMP-0168`, `IMP-0098`) с полной живой интеграцией (0 shelfware) и UI-усилением панели экономики флота:
  1. **`IMP-0099` — FinOps Governance (`control-center/src/core/finops-governance.mjs`)**: версионированные тарифы (`effectiveFromUtc`) и UTC `peakRules` (включая overnight wraparound), валидация `history`/`peakRules` в `pricing-service.mjs`, pre-run оценка стоимости/квоты, бюджетные гейты 50/80/100%, KPI `Cost per Accepted Outcome`, сверка дрейфа провайдера с порогом 3% (`FINOPS_RECONCILIATION_DRIFT`, `FINOPS_BUDGET_GATE`), живой вывод в `usage-economics.mjs` и `fleet-economics-panel.mjs` (с заменой эмодзи `⚡` на векторный `dfIcon('bar-chart')`).
  2. **`IMP-0168` — Governed Multi-AI Continuity Contracts (`control-center/src/core/continuity-contracts.mjs`)**: замороженный `TaskCapsule` с разделением `CAPTURE` / `ANALYZE` / `SYNTHESIZE`, редактированием секретов и проверкой SHA-256 целостности; `AttemptIdentity` с явным `SUPERSEDED`-tombstone при смене провайдера/модели/аккаунта; fail-closed `ProviderUsageReceipt` (`UNKNOWN`/`STALE`/`EXHAUSTED` блокируют dispatch до запуска CLI в `fleet-prompt-runner.mjs`).
  3. **`IMP-0098` — Declarative Adapter Manifests (`control-center/src/core/adapter-manifest.mjs`)**: валидация `transport`, политики `tos.automation` (запрет token proxying и требование official CLI для подписок), `secretRef` (`keyring:`/`env:`, запрет inline-секретов), безопасных JSONPath `eventMap`, полей `deprecated`/`replacedBy`; встроенная проверка в `normalizeCustomProvider`, `adapters.mjs` и `fleet-models.mjs`.

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/adapter-manifest.mjs`
- `control-center/src/core/adapters.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/continuity-contracts.mjs`
- `control-center/src/core/finops-governance.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/pricing-service.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/test/t610-wave-s6-finops-continuity-manifests.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-610-wave-s6-finops-continuity-manifests.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix orchestrator test`
- `npm --prefix desktop test`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block --json`
- `node scripts/df-defect-immunity.mjs --repo-root . --mode block --active-task T-610`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoProfile -File scripts/verify-architecture-budget.ps1`
- `pwsh -NoProfile -File scripts/verify-anti-fake-green.ps1 -ScanRepoDefaults -IncludeStyleRules -Mode Block`
- `git diff --check`
