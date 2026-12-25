# T-545 — Wave 2 Burn-Down: Wire Orchestrator Guards/Isolation/Wave/Vault, Live Zero-Escape & Local-CI CLI

Статус: done

## Цель
1. Подключить **17** высокоценных модулей `orchestrator/src/` (`guards/`, `runtime/`, `isolation/`, `scheduler/`, `router/`, `review/`, `bus/`, `verify/`) в живые команды `orchestrator/src/cli.mjs` (`df orch`: `guards`, `isolation`, `plan-wave`, `verify-vault`, `doctor`) и обогатить `control-center/src/core/arbiter-bridge.mjs` read-only сводкой `guardsSummary`.
2. Дедуплицировать `writeSetsOverlap` в `orchestrator/src/scheduler/dag-scheduler.mjs` через `orchestrator/src/ledger/state-machine-helpers.mjs`.
3. Включить реальный (не `--self-test`) запуск `ze-quick.mjs` и `ze-ratchet.mjs` в `scripts/quality-gate.ps1` (с явным обновлением LF SHA-256 пина в `tests/quality-gate-regressions.ps1`), и подключить `build-task-packet.mjs`, `validate-post-task.mjs`, `verify-review-attestation.mjs` (+ `scripts/lib/json-schema-lite.mjs`) в `scripts/lib/DfCliTask.ps1`.
4. Подключить все **21** модуль `scripts/local-ci/*` через `df gate -LocalCi` в `scripts/lib/DfCliCommands.ps1` (сохраняя ровно 22 команды в `config/studio-registry.json`).
5. Снизить потолок `config/shelfware-baseline.json` (`maxAllowedUnwired`) строго вниз **`78 → 31`**.

## Зона файлов

- `tasks/T-545-wave2-orch-ze-localci-wiring.md`
- `tasks/INDEX.md`
- `orchestrator/src/runtime/cli-subcommands.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/ledger/diagnostics.mjs`
- `orchestrator/src/scheduler/dag-scheduler.mjs`
- `orchestrator/test/cli-wave2-subcommands.test.mjs`
- `control-center/src/core/arbiter-bridge.mjs`
- `control-center/test/no-shelfware-audit.test.mjs`
- `scripts/df.ps1`
- `scripts/lib/DfCliDeskOrch.ps1`
- `scripts/lib/DfCliTask.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/quality-gate.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `config/shelfware-baseline.json`

## Приёмка

- `npm --prefix orchestrator test`, `npm --prefix desktop test`, `node --test scripts/local-ci/*.test.mjs`, `npm --prefix control-center test` — 100% PASS.
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block` — PASS (`sleeping=31`, `unwired=0`, `ratchetSuggestions=0`).
- `df.ps1 orch guards/isolation/plan-wave/verify-vault -Json` и `df.ps1 gate -LocalCi -Json` возвращают валидный JSON с кодом 0.
- `quality-gate.ps1` SHA-256 пин в `tests/quality-gate-regressions.ps1` обновлён и проходит.
- `IMP-0065`, `IMP-0066`, `IMP-0068`, `IMP-0069` закрыты в Журнале улучшений.
