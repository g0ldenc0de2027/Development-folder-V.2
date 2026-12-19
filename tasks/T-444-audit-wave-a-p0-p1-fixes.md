# T-444 — Audit Wave A: fix P0/P1 auth, KB, Trivy, Desktop, Orchestrator, and readiness bugs

Статус: merged

## Зона файлов

- `tasks/T-444-audit-wave-a-p0-p1-fixes.md`
- `tasks/INDEX.md`
- `control-center/src/modules/registry.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/shared-kb-vault.mjs`
- `control-center/src/core/shared-kb-inbox.mjs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/eval/paired-context-eval.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/StudioProfile.psm1`
- `scripts/lib/StudioSigning.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/lib/DepsVulnScanner.ps1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/lib/KbIndexFederation.ps1`
- `scripts/verify-v2-readiness.ps1`
- `scripts/record-adr01-eval.ps1`
- `scripts/m1-pilot-log.mjs`

## Приёмка

- Закрыты оба `P0` из аудита A3: `_appToken` и `confirmAction` на мутирующих/exec действиях `app_kb_action` (`registry.mjs`, `mcp-server.mjs`, `app-click-handler.mjs`), полная проверка symlink-цепочки и `isFile()` в `shared-kb-inbox.mjs` + `rebindScriptPresent` на `scripts/rebind-vault.ps1`.
- Исправлены подтверждённые `P1`: порог `0.85` для `tier=C3` / `owner_role=LEAD_HYBRID` / `data_class=RESTRICTED` в `ARBITER`, `modifiedUtc` бейджа бэкапа в `Mission Control`, поключевое слияние `workspace-roots.json` + `runtime-roots.json`, `DfMcp.psm1` `-Global` импорт (экспорт `ConvertTo-DfSarifReport` сохраняется), федеративный `df kb recall -RequireSharedKb` + `DF_REQUIRE_SHARED_KB=1` в `promote`/`doctor`, приоритет `CRITICAL`/`HIGH` до обрезки Trivy + флаги `--scanners vuln --skip-version-check ...` + `dbVersion`, защита и ACL фильтрация в `desktop/src/main.mjs`, пересчёт `verify-v2-readiness.ps1` из `samples`, строгая валидация `record-adr01-eval.ps1` и `m1-pilot-log.mjs`.
- Пройдены локальные тесты `desktop`, `orchestrator`, `control-center`, `verify-architecture-budget`, `verify-v2-readiness` и полный `quality-gate` (local + hosted).
