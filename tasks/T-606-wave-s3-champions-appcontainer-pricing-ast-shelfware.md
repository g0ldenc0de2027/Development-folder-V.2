# T-606 — Wave S3: AppContainer Sandbox, IANA BucketTimezone & PricingService, Real AST PR Diff, Persistent Circuit Breaker & AST No-Shelfware

- **Статус**: done
- **Ветка**: `task/T-606-wave-s3-champions-appcontainer-pricing-ast-shelfware`
- **Цель**: Закрыть Wave S3 (вживление чемпионов из БЗ `0. OBSIDIAN` и OSINT по итогам 7-ИИ A3-аудита):
  1. Нативный Windows AppContainer (`sandboxrs-windows` + матрица `isobox` `intersectCapabilities`/`unionCapabilities`) + `sandbox-probe` self-probe.
  2. `Javis603/token-monitor` IANA `BucketTimezone` (DST-safe день/час) + `PricingService` (атомарный NTFS-кэш и сохранение `lastGoodCatalog` при сбое) + `freeOnly`/`allowPaidFallback`.
  3. Реальный delimiter-aware AST `git diff` и blast radius по `.index/code-graph.sqlite` в `pr-release-gate.mjs`.
  4. Персистентный `llm-circuit-breaker-store.mjs` с NTFS DACL, `exportState`/`hydrateState` и выводом `getSnapshot()` в `fleet-models`/`usage-economics`.
  5. Token/AST-граф экспорта/импорта `scripts/lib/esm-export-graph.mjs` в `verify-no-shelfware.mjs` (`knip`-подход), удаление `88` мёртвых внутренних `export` и `2` мёртвых обёрток (`trulyDeadExportsCount = 0`, `coreExportCoveragePct = 95.3%`).

## Зона файлов

- `config/shelfware-baseline.json`
- `control-center/package.json`
- `control-center/src/core/adapters.mjs`
- `control-center/src/core/agy-acp-policy.mjs`
- `control-center/src/core/alp-lut-release-passport.mjs`
- `control-center/src/core/anti-theatre-evals.mjs`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/cli-freshness.mjs`
- `control-center/src/core/code-graph-store.mjs`
- `control-center/src/core/commercial-ideas-logic.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/cross-ide-handoff.mjs`
- `control-center/src/core/df-studio-mcp-catalog.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/free-models-radar.mjs`
- `control-center/src/core/kb-hybrid-search.mjs`
- `control-center/src/core/kb-provenance-consolidation.mjs`
- `control-center/src/core/kernel-primitives.mjs`
- `control-center/src/core/leak-guard-policy.mjs`
- `control-center/src/core/llm-circuit-breaker-store.mjs`
- `control-center/src/core/llm-circuit-breaker.mjs`
- `control-center/src/core/local-session-security.mjs`
- `control-center/src/core/mcp-economy.mjs`
- `control-center/src/core/mcp-installer-plan.mjs`
- `control-center/src/core/mimo-gateway-client.mjs`
- `control-center/src/core/multi-account-telemetry.mjs`
- `control-center/src/core/platform-adapters.mjs`
- `control-center/src/core/policy-kernel.mjs`
- `control-center/src/core/pr-structural-diff.mjs`
- `control-center/src/core/pricing-service.mjs`
- `control-center/src/core/project-viewer-bridge.mjs`
- `control-center/src/core/project-wizard-io.mjs`
- `control-center/src/core/project-wizard-logic.mjs`
- `control-center/src/core/radar-scout-bridge.mjs`
- `control-center/src/core/shared-kb-vault.mjs`
- `control-center/src/core/spec-studio-engine.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/telemetry-pricing.mjs`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/token-watch.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/core/widget-state-machine.mjs`
- `control-center/src/core/win-safe-io.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/test/no-shelfware-audit.test.mjs`
- `control-center/test/t606-wave-s3-pricing-ast-breaker-shelfware.test.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/runtime/appcontainer-sandbox.mjs`
- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `orchestrator/test/t606-wave-s3-appcontainer-sandbox.test.mjs`
- `scripts/lib/esm-export-graph.mjs`
- `scripts/verify-no-shelfware.mjs`
- `tasks/INDEX.md`
- `tasks/T-606-wave-s3-champions-appcontainer-pricing-ast-shelfware.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix orchestrator test`
- `npm --prefix desktop test`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block --json`
- `node scripts/df-defect-immunity.mjs --self-test && node scripts/df-defect-immunity.mjs --repo-root . --mode block --active-task T-606`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoProfile -File scripts/verify-architecture-budget.ps1`
- `pwsh -NoProfile -File scripts/verify-anti-fake-green.ps1 -ScanRepoDefaults -Mode Block`
- `git diff --check`
