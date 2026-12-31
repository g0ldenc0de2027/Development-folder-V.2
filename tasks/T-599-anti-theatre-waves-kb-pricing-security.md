# T-599 — Anti-Theatre Gates, Real Wave A–D Wiring, MCP Annotations, Pricing & Schema-2 KB Pipeline

- **Статус**: in_progress
- **Ветка**: `task/T-599-anti-theatre-waves-kb-pricing-security`
- **Цель**: Исправить замечания A3-аудита Волны 2 (`DF-A3-06`, `DF-A3-07`, `DF-A3-08`, `DF-A3-12`, `DF-A3-13`, `DF-A3-14`, `DF-A3-17`, `DF-A3-18`, `DF-A3-22`, `DF-A3-23`, `DF-A3-24`, `IMP-0271`): (1) Wire 8 (`verify-no-shelfware.mjs`) по умолчанию в режиме `block`, стрип строковых литералов, dead-import проверка `orchestrator/src` и `desktop/src`, метрики `unusedExportsCount`/`coreExportCoveragePct`; (2) `verify-staged-shift-left.mjs` — fail-closed на `readBlob === null`, `=======` и отступные маркеры конфликтов в коде, расширение охвата на `desktop/src/**/*.mjs` и `control-center/src/ui/*.html`, проверка новых эмодзи/динбатов `U+2600-27BF`; (3) anti-theatre тесты `t596` и `no-shelfware-audit`; (4) `wave-a` `Outputs` digests и `wave-c` replay ID/deadline валидация; (5) реальные данные вместо пустых `{}` / `ephemeral_self_test` в 5 модулях Волн A–D; (6) `auto-calibrate-telemetry.mjs` SQL-агрегация, чанковый подсчёт JSONL и `walMayBeStale`; (7) `mcp-server.mjs` + `tool-auth-policy.mjs` корректный `destructiveHint` для multi-action тулов; (8) `pricing-catalog.json` + нормализация label-имён Antigravity; (9) `improvement-journal.mjs` Schema-2 JSON для `local_kb`, `reconcile_shared_kb` (`shared_kb_promoted`) и усиленный G3.

## Зона файлов

- `control-center/package.json`
- `control-center/pricing-catalog.json`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/src/core/improvement-journal-logic.mjs`
- `control-center/src/core/shelfware-audit-bridge.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/core/wave-a-economy-cache.mjs`
- `control-center/src/core/wave-c-cockpit-durable.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/no-shelfware-audit.test.mjs`
- `control-center/test/t596-wave-wiring-ui-desktop.test.mjs`
- `control-center/test/t599-anti-theatre-and-fixes.test.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/src/runtime/cli-subcommands.mjs`
- `scripts/verify-no-shelfware.mjs`
- `scripts/verify-staged-shift-left.mjs`
- `tasks/T-599-anti-theatre-waves-kb-pricing-security.md`
- `tests/df-cli-regressions.ps1`
- `tests/t599-anti-theatre-checks.ps1`

## Проверка

- `pwsh -NoLogo -NoProfile -File tests/t599-anti-theatre-checks.ps1`
- `pwsh -NoLogo -NoProfile -File tests/t597-shift-left-guards-checks.ps1`
- `node --test --test-timeout=60000 control-center/test/t599-anti-theatre-and-fixes.test.mjs control-center/test/t596-wave-wiring-ui-desktop.test.mjs control-center/test/no-shelfware-audit.test.mjs control-center/test/improvement-journal.test.mjs control-center/test/t587-wave2-second-brain.test.mjs control-center/test/t590-wave-a-economy-codegraph-ci.test.mjs control-center/test/t592-wave-c-memory-cockpit-durable.test.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json`
- `git ls-files --eol` and `git diff --check`
