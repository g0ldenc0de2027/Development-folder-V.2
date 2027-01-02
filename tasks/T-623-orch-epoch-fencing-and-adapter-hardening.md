# T-623 — Orchestrator Lease-Epoch Fencing & Adapter Hardening

Статус: done

## Зона файлов

- `orchestrator/src/adapters/api-gateway.mjs`
- `orchestrator/src/adapters/mcp-hub.mjs`
- `orchestrator/src/ledger/state-machine-guards.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/test/t623-epoch-fencing-and-adapters.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-623-orch-epoch-fencing-and-adapter-hardening.md`

## TaskPacket

- **req_id:** V5-3, Orchestrator-Audit-Closure
- **mode:** solo
- **max_steps:** 20
- **max_retries:** 2
- **budget_usd:** 0.5
- **generator_model:** gemini-helium-high
- **evaluator_model:** none
- **skip_style:** true

## Приёмка

- **O-1 (S1):** `beginPreSpawnRun` and `completeRun` verify `assignment.lease_epoch === currentCoordinatorLease.lease_epoch` when a coordinator lease exists, throwing `ERR_STALE_LEASE_EPOCH` (409) without mutating task or run state.
- **O-2 (S2):** `ApiGateway.executeWithFallback` awaits `onAttempt(target, i)` inside the try/catch so async hook rejections do not crash the process via unhandled rejection.
- **O-3 (S2):** `McpHub.callTool` enforces strict `https:` (or `http:` only when `allowInsecureHttp=true`) protocol allowlist, rejecting `file:`, `data:`, `ftp:`, etc. with `ERR_MCP_INSECURE_ENDPOINT` (403).
