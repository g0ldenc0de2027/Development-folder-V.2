# T-516 — arbiter core data safety

Статус: done

## Зона файлов

- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/todo-store.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/test/todo-planner.test.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/permits.mjs`
- `orchestrator/src/ledger/state-machine-helpers.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/runtime/malfex-guard.mjs`
- `orchestrator/src/verify/sealed-vault.mjs`
- `orchestrator/test/audit-t516-regressions.test.mjs`
- `orchestrator/test/windows-runtime-and-git.test.mjs`
- `tasks/T-516-arbiter-core-data-safety.md`

## Приёмка

- Закрыты `CDX-001` (`STARTING` без PID не доказывает нулевой эффект), `CDX-002` (fail-closed отказ перехвата неистёкшей или невалидной аренды координатора с `409 ERR_COORDINATOR_LEASE_HELD`), `CDX-003` (`parseJsonArrayStrict` во всех путях `write_set_json` в т.ч. `permits.mjs`), `CDX-004` (`BugOutbox.isReleaseBlocked()` требует валидный ненулевой 40/64-hex `mergeResultSha` для `VERIFIED_CLOSED` P0), `CDX-005` & `CDX-008` (`TodoStore.undo()` сохраняет битую запись с `undone:false`; `close()` при ошибке `_initSchema()`), `CDX-006` & `CDX-007` (`cache-engine` не снимает живой лок по PID и закрывает/удаляет FD при ошибке `writeSync`), `CDX-009` (`PRAGMA busy_timeout` до `PRAGMA journal_mode = WAL`), `CDX-013` (`readBoundedUtf8` с циклом дочитывания в `queue-workbenches.mjs`), `QDR-005` (`policySignature` строгий 64-hex SHA-256 в `malfex-guard.mjs`).
- Независимое ревью **WorkBuddy (`hy4flash-free`)**: все 4 замечания устранены (fail-closed при `NaN` `expires_utc`, `permits.mjs` + `state-machine.mjs:488` strict JSON, цикл дочитывания в `readBoundedUtf8`, проверка живого PID в `cache-engine`).
- Тесты: `orchestrator` **`113/113` PASS**, `control-center` `npm run verify` — зелёный.
