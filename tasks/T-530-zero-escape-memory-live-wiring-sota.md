# T-530 — zero escape memory live wiring sota

Статус: done

## Зона файлов

- `config/audit-registry.json`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/src/ui/views/operations-telemetry-panels.mjs`
- `control-center/test/crossmem-intelligence.test.mjs`
- `orchestrator/src/context/context-compiler.mjs`
- `orchestrator/test/context-providers.test.mjs`
- `scripts/quality-gate.ps1`
- `scripts/verify-diff-checkwash.mjs`
- `scripts/verify-memory-kb-hygiene.mjs`
- `tasks/INDEX.md`
- `tasks/T-530-zero-escape-memory-live-wiring-sota.md`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `scripts/verify-diff-checkwash.mjs --self-test` PASS (`cases=5`: assertion drop, matcher weaken, skip added, baseline raise + clean refactor negative twin) и подключён в `scripts/quality-gate.ps1` (`--self-test` + `--base $BaseRef --mode shadow`).
- `orchestrator/src/context/context-compiler.mjs`: `mem-sentry.mjs` подключён внутрь `buildUnifiedMemoryPack()`, а `context-providers.mjs` — в `compileFromProviders()`; проверено `orchestrator/test/context-providers.test.mjs`.
- `scripts/verify-memory-kb-hygiene.mjs`: подключён `kb-lineage.mjs` (`--lineage-record`, `--withdraw`, `--verify-forget`), RU/EN стемминг `ё→е` и 10-паровый `--eval-recall` (`Recall Precision@3 = 1.0`); `KB-HYGIENE-M4-SELFTEST=PASS cases=5`.
- `control-center`: подключён `collectFleetContextXray()` в `usage-economics.mjs`, добавлена полоса `Fleet Context X-Ray v2` (8 ИИ) в `fleet-economics-panel.mjs`, честные `preventionRateDefined` / `н/д (Shadow)` / `Эпизоды` / `Pending` в `auto-calibrate-telemetry.mjs` и `operations-telemetry-panels.mjs`; проверено через `dom-contract.mjs` в `crossmem-intelligence.test.mjs`.
- `config/audit-registry.json`: все 14/14 P0 дефектов привязаны к реальным `guardId` (`scorecard.blocking.p0GuardCoverage.pass === true`), `AUDIT-REGISTRY=PASS`, `studio-registry` 22/41/9 PASS.
- `$expectedGateScriptSha256` обновлён в `tests/quality-gate-regressions.ps1`; `tasks/INDEX.md` синхронизирован через `df task index -Write && -Check`.
