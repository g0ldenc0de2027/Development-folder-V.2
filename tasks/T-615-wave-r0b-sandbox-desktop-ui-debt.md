# T-615: Wave R0b — Win32 Sandbox/JobObject, Desktop allowLan Security, UI Modals/CSP & IMM-08 Debt Closure

- **Статус**: done
- **Ветка**: `task/T-615-wave-r0b-sandbox-desktop-ui-debt`
- **База**: `main @ 5c015d8` (Zero-Recurrence DF v4 Phase 1 + Wave R0a live)
- **Закрываемые IMP**: `IMP-0342` (L3 approved), `IMP-0353` (L3 approved), `IMP-0356` (L3 approved), `IMP-0358` (`DF-UI01..04`).
- **Закрываемые записи долга (R0)**: 25 записей (`DEBT-001..009`, `DEBT-011..014`, `DEBT-016..018`, `DEBT-029..036`, `DEBT-038`), `config/remediation-debt-register.json`: `35 -> 10` (`0` оставшихся R0 записей).

## Цель
1. `IMP-0353` (`appcontainer-sandbox.mjs`, `win32-appcontainer-runner.ps1`): вынести inline C#/Add-Type в ревьюируемый PS1 (`DEBT-029`), заменить `lpEnvironment=IntPtr.Zero` на строгий UTF-16LE allowlist env block (`DEBT-030`), поддержать `stdinBase64` pipe, выставлять `aclGrantAttempted = true` до `icacls /grant` с гарантированным `/remove:g` в `finally`.
2. `IMP-0342` (`process-runner.mjs`, `job-object.mjs`, `win32-job-runner.ps1`, `FactoryCi.ps1`, `sandbox.ps1`): вынести inline C#/Add-Type в ревьюируемый PS1 (`DEBT-031`), включить Win32 Job Object по умолчанию при `sandboxMode='job_object'` на Windows (без `stdinText`/`logDir`), не скрывать `osJobObjectBound`/`jobObjectUsed`/`cleanupMechanism`/`jobStrategy`, прокинуть `env`/`stdinText`/`logDir`/`aclRevoked` в AppContainer ветке, убрать `cmd /c` в `FactoryCi.ps1` и `sandbox.ps1` (`DEBT-034`, `DEBT-035`).
3. `IMP-0356` (`desktop/src/main.mjs`, `desktop/src/desktop-extras.mjs`): строгая валидация `Host` при `allowLan=true`, `Secure` cookie `df_desktop_sid` и отказ от передачи cookie по cleartext non-loopback LAN, с net LOC shrink `main.mjs` (`> 1100 LOC`).
4. `IMP-0358` (`DF-UI01..04`): `confirmModal` для `remove-provider`, `run-wave`, `stop-job`, `runner-drain`; единый `closeTransientAppModals` для `close-modal`; паритет `canCreateProject` ↔ `DESKTOP_ALLOWED_UI_TOOLS` (`app_factory_action`, `app_save_project_plan`, `DEBT-036`, `DEBT-038`); SHA-256 CSP без `script-src 'unsafe-inline'` в `template.html` и `token-watch-template.html` (`DEBT-032`, `DEBT-033`).
5. Закрыть все 16 оставшихся `IMM-08` R0-записей (`DEBT-001..009`, `DEBT-011..014`, `DEBT-016..018`) парными entry-point тестами через `registry.invokeTool(...)`.

## Зона файлов
- `config/remediation-debt-register.json`
- `control-center/package.json`
- `control-center/scripts/build-ui.mjs`
- `control-center/src/modules/projects-factory.mjs`
- `control-center/src/ui/app-helpers.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/template.html`
- `control-center/src/ui/token-watch-template.html`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/app-click-misc.mjs`
- `control-center/test/t615-wave-r0b-ui-security.test.mjs`
- `control-center/test/aud0003-p1-remediation.test.mjs`
- `control-center/test/audit-analytics.test.mjs`
- `control-center/test/audit-combine-wave2.test.mjs`
- `control-center/test/audit-combine-wave3.test.mjs`
- `control-center/test/audit-combine-wave4.test.mjs`
- `control-center/test/crossmem-intelligence.test.mjs`
- `control-center/test/design-studio-v3-wave1.test.mjs`
- `control-center/test/design-studio-v3-wave3.test.mjs`
- `control-center/test/design-studio-v3-wave4.test.mjs`
- `control-center/test/dual-mode-ui.test.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/t575-legacy-mining-upgrades.test.mjs`
- `control-center/test/t578-hybrid-ci-runner-manager.test.mjs`
- `control-center/test/t587-wave2-second-brain.test.mjs`
- `control-center/test/t589-wave4-quality-ui.test.mjs`
- `control-center/test/t600-ui-parity-guards.test.mjs`
- `control-center/test/t608-craft-cdp-a2a-guards.test.mjs`
- `control-center/test/t610-wave-s6-finops-continuity-manifests.test.mjs`
- `desktop/src/desktop-extras.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `orchestrator/src/runtime/appcontainer-sandbox.mjs`
- `orchestrator/src/runtime/job-object.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `orchestrator/src/runtime/win32/win32-appcontainer-runner.ps1`
- `orchestrator/src/runtime/win32/win32-job-runner.ps1`
- `orchestrator/test/t575-win32-job-and-path.test.mjs`
- `orchestrator/test/t606-wave-s3-appcontainer-sandbox.test.mjs`
- `scripts/lib/FactoryCi.ps1`
- `scripts/local-ci/sandbox.ps1`
- `scripts/verify-anti-fake-green.ps1`
- `tasks/INDEX.md`
- `tasks/T-615-wave-r0b-sandbox-desktop-ui-debt.md`
