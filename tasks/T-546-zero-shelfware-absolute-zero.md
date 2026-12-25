# T-546 — Absolute Zero Shelfware (`31 → 0`)

Статус: done

## Цель
Полностью обнулить `config/shelfware-baseline.json` (`maxAllowedUnwired: 31 → 0`, `allowedUnwired: []`):
1. Подключить оставшиеся **19** модулей `orchestrator/src/` (`adapters/`, `context/`, `eval/`, `review/`, `merge-train/`, `runtime/`, `scheduler/`, `skills/`, `telemetry/`, `watchdog/`) через `orchestrator/src/runtime/cli-subcommands-extra.mjs` и 4 read-only команды `df orch` (`adapters`, `context-map`, `merge-train`, `telemetry-audit`).
2. Подключить оставшиеся **12** скриптов `scripts/` в живые точки входа:
   - `df orch pilot-log` (`scripts/m1-pilot-log.mjs`), `df orch adr01-eval` (`scripts/record-adr01-eval.ps1`)
   - `df desk owner-decisions` (`scripts/update-project-owner-decisions.ps1`)
   - `df task maintenance` (`scripts/invoke-git-maintenance.ps1`), `df task setup-isolation` (`scripts/setup-worker-isolation.ps1`)
   - `df pr merge` (`scripts/github/merge-reviewed-pr.ps1`)
   - `df gate -TrackedEol` (`scripts/verify-tracked-eol.ps1`), `-ZeQuick` (`scripts/ze-quick.ps1`), `-ProjectCi` (`scripts/project-ci.ps1`), `-DesktopInstaller` (`scripts/build-desktop-installer.ps1`)
   - `scripts/verify-no-shelfware.mjs`: реальный импорт `scripts/lib/dom-contract.mjs` (`assertNoRawScriptOrHandler`) в Wire 2 + включение реально запускаемых `quality-gate.ps1` тест-раннеров (`tests/pbt/zero-escape-pbt.test.mjs`) в seed-корпус Wire 1b (автоматически достигает `scripts/lib/micro-pbt.mjs`).
3. Снизить потолок `config/shelfware-baseline.json` до **`0`** и закрепить жёсткий замок в `control-center/test/no-shelfware-audit.test.mjs`.

## Зона файлов

- `tasks/T-546-zero-shelfware-absolute-zero.md`
- `tasks/INDEX.md`
- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/src/runtime/stack-provisioner.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/test/cli-wave3-subcommands.test.mjs`
- `scripts/df.ps1`
- `scripts/lib/DfCliDeskOrch.ps1`
- `scripts/lib/DfCliTask.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/verify-no-shelfware.mjs`
- `config/shelfware-baseline.json`
- `control-center/test/no-shelfware-audit.test.mjs`
- `control-center/test/improvement-journal.test.mjs`

## Приёмка

- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block` → **`NO-SHELFWARE=PASS (sleeping=0; unwired=0; deadUiActions=0; unwiredTools=0; ratchetSuggestions=0)`**.
- `npm --prefix orchestrator test`, `npm --prefix desktop test`, `npm --prefix control-center test`, `tests/df-docs-and-gc-regressions.ps1`, `verify-studio-registry.ps1`, `verify-architecture-budget.ps1` — 100% PASS.
- `df orch adapters/context-map/merge-train/telemetry-audit -Json`, `df gate -TrackedEol`, `df gate -ZeQuick` — exit 0.
- `IMP-0067` закрыт в Журнале улучшений.
