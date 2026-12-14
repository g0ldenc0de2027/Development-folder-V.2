# T-387 — Harden ARBITER CLI bootId/read-only DB, ledger TX invariants, and job/review guards

Статус: in_progress

## Зона файлов

- `tasks/T-387-p1-arbiter-ledger-hardening.md`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/permits.mjs`
- `orchestrator/src/ledger/pilot-parser.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/ledger/budget-tx.mjs`
- `orchestrator/src/runtime/job-object.mjs`
- `orchestrator/src/review/cross-review-engine.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `orchestrator/test/permits-and-recovery.test.mjs`
- `orchestrator/test/windows-runtime-and-git.test.mjs`
- `orchestrator/test/review-oracle-and-merge-train.test.mjs`

## Приёмка

- `P1-12`: `cli.mjs` validates commands before opening DB, avoids creating DB/dirs on read-only commands when uninitialized, opens existing DBs with `{ readOnly: true }`, and computes a deterministic 60s-bucketed `bootId` in `reconcile`.
- `P1-13`: Expired permits persist `EXPIRED` after TX exit; `pilot-parser.mjs` persists `REJECTED` + `PILOT_SUBMISSION_REJECTED` before rethrowing; `writeSetsOverlap` normalizes `..` and glob patterns without false positives; `completeRun` sets `dispatch_outbox.effect_axis='INDETERMINATE'` on `UNKNOWN_PENDING`; `budget-tx.mjs` increments `accepted_outcomes` on `usageUnknown` and rejects `releaseReservationNoEffectInTx` on `SETTLED`; `db.mjs` binds `correlation_id`, `task_id`, `run_id` into v2 event hashes while preserving legacy v1 row verification.
- `P1-14`: `job-object.mjs` passes `DF_LOCK_TARGET` via environment variable instead of CLI arg; `cross-review-engine.mjs` includes `provider` and `context` aliases alongside `providerFamily` and `contextIsolation`.
- Verification: `node --disable-warning=ExperimentalWarning --test test/*.test.mjs` and `tests/df-cli-regressions.ps1` pass cleanly.
