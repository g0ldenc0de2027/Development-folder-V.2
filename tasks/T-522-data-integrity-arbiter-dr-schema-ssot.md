# T-522 — Wave 2: Data Integrity, ARBITER Tri-State Recovery, Evidence-Backed DR/Decommission & Schema SSOT Parity

Статус: done

## Зона файлов

- `tasks/T-522-data-integrity-arbiter-dr-schema-ssot.md`
- `tasks/INDEX.md`
- `control-center/src/core/todo-store.mjs`
- `control-center/test/todo-planner.test.mjs`
- `control-center/src/core/cache-engine.mjs`
- `control-center/test/v21-resilience.test.mjs`
- `control-center/src/core/platform-adapters.mjs`
- `control-center/test/platform-adapters.test.mjs`
- `control-center/src/core/claim-grounding.mjs`
- `control-center/test/crossmem-intelligence.test.mjs`
- `control-center/design-system/dna-compiler.mjs`
- `control-center/design-system/uispec-validator.mjs`
- `control-center/test/audit-t490.test.mjs`
- `control-center/test/contract-schema-parity.test.mjs`
- `control-center/package.json`
- `orchestrator/src/ledger/state-machine-helpers.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/test/audit-t516-regressions.test.mjs`
- `scripts/lib/HandoverGuards.ps1`
- `tests/df-handover-regressions.ps1`
- `scripts/lib/StudioBackup.psm1`
- `tests/df-backup-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/gate-attacks/run-gate-attacks.mjs`

## Приёмка

- `M2-P1-05` (`CDX-005`): `TodoStore.undo()` проверяет обязательные поля каждого из 10 `action_type` и отклоняет неизвестный `action_type` без удаления записи из `todo_undo_log` (никаких `{ undone: true }` на `{}`).
- `M2-P1-06` & `M2-P2-12` (`CDX-003`, `CDX-006`, `CDX-010`, `A3-R-001`): `parseJsonArrayStrict(..., { required: true })` на всех 4 `write_set_json` в `state-machine.mjs`; `reconcileOnBoot` выполняет внешние проверки PID вне `withImmediateTx` и различает `MATCH`/`MISMATCH`/`UNAVAILABLE`/`INVALID_METADATA` (`PID_START_TIME_UNAVAILABLE` вместо ложного `PID_REUSED_DEAD`); `cache-engine.mjs` удаляет aged lock только при подтверждённом `DEAD` (`ESRCH`).
- `M2-P2-13` (`CDX-011`, `CDX-012`): `safeFetch` ограничивает `dns.lookup` общим deadline-бюджетом (`SAFE_HTTP_TIMEOUT`); `claim-grounding.mjs` сканирует длинные строки (> 4096 симв.) скользящими перекрывающимися окнами без потери хвоста.
- `M2-P1-07` & `M2-P2-10` (`KMI-002`, `KMI-003`, `KMI-012`): `Test-DfDecommissioningReadiness` проверяет реальный ZIP архив на диске, SHA-256 и `BACKUP-MANIFEST.json` внутри ZIP (отвергая фиктивный 64×`'a'`); `StudioBackup.psm1` пишет `sqliteSources` (без абсолютных путей хоста), обходит `.sqlite` рекурсивно без reparse-point, считает `sqliteCovered` по множеству идентификаторов и учитывает его в `rpoTargetOk`.
- `M2-P2-11` (`KMI-005`): `uispec-validator.mjs` полностью выровнен с `contracts/design.uispec.v1.schema.json`; новый `control-center/test/contract-schema-parity.test.mjs` компилирует все 13 схем `contracts/*.schema.json` через AJV 2020-12 и проверяет паритет на всех контрпримерах.
