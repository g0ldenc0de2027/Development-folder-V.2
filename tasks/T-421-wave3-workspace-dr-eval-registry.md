# T-421 — Wave 3: P10 Workspace DR & Installer/Quarantine Honesty, P12 Paired Context Eval & Decommissioning, Studio Registry Verifier

Статус: merged

## Зона файлов

- `tasks/T-421-wave3-workspace-dr-eval-registry.md`
- `tasks/INDEX.md`
- `config/studio-registry.json`
- `scripts/verify-studio-registry.ps1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/build-desktop-installer.ps1`
- `scripts/verify-npm-quarantine.ps1`
- `scripts/lib/ProjectHandover.psm1`
- `orchestrator/src/eval/paired-context-eval.mjs`
- `orchestrator/test/paired-context-eval.test.mjs`
- `tests/df-registry-checks.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/desktop-installer-checks.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-deps-regressions.ps1`

## Приёмка

- `P10` (`StudioBackup.psm1`): `Get-DfWorkspaceBackupMap` документирует включённые и исключённые поверхности (вкл. WAL-БД и `%LOCALAPPDATA%`); `Invoke-DfBackupRun -SqliteDbSnapshots` снимает консистентные online-снимки `VACUUM INTO`, проходящие `PRAGMA integrity_check` (`tests/df-backup-regressions.ps1`).
- `P10` (`build-desktop-installer.ps1` & `verify-npm-quarantine.ps1`): манифест инсталлятора честно отражает `edition` (`full-with-ui` | `shell-only`), `uiBundled` и поддерживает `-RequireUiBundle` (`INSTALLER_UI_BUNDLE_REQUIRED`); `verify-npm-quarantine.ps1 -Json` возвращает честный `mode` (`live_npm_config` | `static_npmrc_only`) и `liveEnforced` (`tests/desktop-installer-checks.ps1`, `tests/df-registry-checks.ps1`).
- `P10` / `P12` (`ProjectHandover.psm1` & `paired-context-eval.mjs`): `Test-DfCleanRoomHandover` валидирует структуру CycloneDX `specVersion`/`version`/`components`; `Test-DfDecommissioningReadiness` проверяет `RETIRED-CHECKLIST.md`, clean-room и backup; `evaluatePairedContextRuns` жёстко отбрасывает потерю ограничений (`A23`), исключает синтетические прогоны, проверяет `n >= 30` и `substrate >= 0.70`, а также разделяет USD и человеческие минуты реворка (`orchestrator/test/paired-context-eval.test.mjs`, `tests/df-handover-regressions.ps1`).
- Единый проверяемый реестр (`config/studio-registry.json` + `scripts/verify-studio-registry.ps1`): сверяет живые CLI-команды (22), MCP-инструменты (34), профили (9), тиры (3) и уровни NDA (3), падает fail-closed при расхождении (`tests/df-registry-checks.ps1`).
- Подтверждено локально в `.worktrees/T-421`: `orchestrator` (`npm test`), `verify-studio-registry.ps1`, целевые регрессионные тесты, `quality-gate.ps1`, `verify-task-scope.ps1 -TaskId T-421` и `task-worktree-audit.ps1 -Mode Audit`.
