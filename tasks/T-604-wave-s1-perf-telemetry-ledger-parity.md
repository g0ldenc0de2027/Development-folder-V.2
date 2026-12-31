# T-604 — Wave S1: SQLite CAS Cache, Telemetry & Honest Statuses, MCP Parity, Ledger v3 & Router Scoring

- **Статус**: done
- **Ветка**: `task/T-604-wave-s1-perf-telemetry-ledger-parity`
- **Цель**: Закрыть Wave S1 находки 7-ИИ A3-аудита (`DF-AUD-03`, `DF-AUD-08` UI sidebar parity, `DF-AUD-12`, `DF-AUD-13`, асимметрия редактирования и regex-аннотации в `mcp-server.mjs`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/sqlite-wal-valve.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/telemetry-pricing.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`
- `control-center/test/t604-wave-s1-perf-telemetry-parity.test.mjs`
- `control-center/test/v21-resilience.test.mjs`
- `orchestrator/src/ledger/budget-tx.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/schema.mjs`
- `orchestrator/src/ledger/telemetry-store.mjs`
- `orchestrator/src/router/six-step-router.mjs`
- `orchestrator/test/permits-and-recovery.test.mjs`
- `orchestrator/test/t604-wave-s1-ledger-router.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-604-wave-s1-perf-telemetry-ledger-parity.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix orchestrator test`
- `npm --prefix desktop test`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode shadow --json`
- `git diff --check`
