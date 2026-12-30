# T-591 — Wave B: MCP Governance, Sandbox Egress Policy, ReDoS Guard & Eval Transcript Ledger

- **Статус**: done
- **Ветка**: `task/T-591-wave-b-governance-sandbox-evals`
- **Цель**: Внедрить Wave 7 / Волна B (clean-room): anchored cwd mandatory deny (`DF-SEC-66`), loopback-only fd-decider egress proxy validator (`DF-SEC-65`, `AP-091`), fail-closed sandbox label selector (`DF-SEC-67`, `AP-092`), структурный ReDoS-валидатор и fail-closed regex condition (`DF-SEC-68`), DID/HMAC-SHA256 trust guardrail с `requireIdentity=true` (`DF-AGT-44`, `AP-093`), per-tool RBAC policy bindings с commit-before-invalidate и без `null` admin bypass (`DF-AGT-45`, `DF-SEC-69`, `AP-094`), SEP-2640 chunked `read_mcp_skill`, ACP-to-MCP transport normalizer и экранирование AgentCards (`DF-AGT-50`, `DF-AGT-51`, `AP-104`), bounded variable resolver с cycle detection (`DF-CAL-29`, `AP-097`), refcounted OTLP lifecycle (`DF-CAL-28`), pooled transcript ledger (`DF-CAL-30`, `AP-098`), guard-scan coverage (`DF-OBS-33`, `AP-096`) и resizable concurrency limiter (`DF-AGT-46`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/wave-b-evals-transcript.mjs`
- `control-center/src/core/wave-b-sandbox-governance.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/test/t591-wave-b-governance-sandbox-evals.test.mjs`
- `orchestrator/src/adapters/mcp-hub.mjs`
- `orchestrator/test/t591-wave-b-mcp-hub.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-591-wave-b-governance-sandbox-evals.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build`
- `node --test control-center/test/t591-wave-b-governance-sandbox-evals.test.mjs && npm --prefix orchestrator test`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
