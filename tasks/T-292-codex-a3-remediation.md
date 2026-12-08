# T-292 — Устранение замечаний кросс-ИИ аудитов A3 и синхронизация DF Control Center / ARBITER / Desktop / PowerShell

Статус: done

## Цель

Устранить все подтверждённые замечания из 7 независимых отчётов аудита A3 от `2026-12-08` (ChatGPT Codex `A3-01`..`A3-16` + консенсус-находки Qoder, WorkBuddy AI, MiniMax Code, GitHub Copilot, Kiro, Xiaomi MiMo AI) согласно `Аудиты/2026-12-08__План-исправлений-по-аудитам-A3.md`:
1. Заблокировать векторы инъекций/обхода границ в MCP и UI Control Center (`app_mimo_desktop_gateway` override args, `validateToolArgs` строгая проверка неизвестных полей и лимитов, `resolveScopedPath` с `realpathSync`, `template-evolution` `targetRoot` confinement, строгий `validateTicketTestCommand`, изоляция `DF_CONTROL_CENTER_HTML`).
2. Исправить надёжность runtime и целостность данных Control Center (`emergency_stop_all` и подтверждение убийства PID-дерева, межпроцессная блокировка `withConfigLock` + fail-closed `CONFIG_CORRUPT`, ленивый `node:sqlite` + `zstd` guard + выравнивание `engines.node >= 22.5.0 (recommendedMajor: 24)`, точный расчёт `uncachedInputTokens` и округления `dailySeries`, учёт `-wal`/`-shm` и ошибок чтения SQLite в Cursor, честный `ok`/`partial` в `app_refresh_prs` + TTL, изоляция lifetime `localEngineStats`, доступность Command Palette ARIA + focus-trap/restore).
3. Полностью синхронизировать живой плагин `df-control-center` в `control-center/` (1:1 с LF, `package-lock.json`, `npm ci`), обновить `install-control-center.ps1` (lockfile, `npm ci`, защита от перезаписи дрейфа без `-Force`), `.gitignore` (`.mimosa/`), `config/runtime-support.json`, `scripts/quality-gate.ps1` (подключить `orch-isolation-and-delivery.ps1` и `desktop-installer-checks.ps1`), `.github/workflows/quality-gate.yml` (`desktop` tests).
4. Устранить замечания A3 в `orchestrator/` (`settleReservationInTx` при `usageUnknown`, проверка `taskId`/`specEpoch`/`writeScopeDigest` в `consumePermitInTx`, MRV-планировщик `scheduleParallelDagWave`, честные метаданные изоляции в `job-object.mjs`, опциональный `--verify-chain` в CLI `status`), `desktop/` (маршрут `/` UI/shell и реальные `arbiter:summary`/`telemetry:read` + `desktop.test.mjs`) и модулях PowerShell (`StudioBackup.psm1` ratio guard + `Restore-DfBackupArchive` + сохранение первичных исключений в `finally` `Test-DfBackupRestoreDrill`, `scripts/df.ps1` `df backup restore`, `ProjectHandover.psm1` optional `-SmokeCommand`, `DfMcp.psm1` `activeRuns`/`latestAssignmentStatus`/`cpao`).
5. Волна 4: закрыть в `df-control-center` и `control-center/` `<meta>` CSP (`template.html` + `build-ui.mjs`), валидацию метасимволов в `customProviders` (`config-store.mjs`), расширенную редакцию секретов (`redaction.mjs`), SHA-256 хэширование ключа кэша и fail-closed fallback в DeepSeek probe (`adapters.mjs`), escaping Grok CLI и пометку референсных/незаданных тарифов в `usage-economics.mjs`/`operations-views.mjs`, дополнительные A11y-ориентиры (`app.mjs`) и `TEST-01`/`T-294`, усилить `control-center/.gitignore` (`SEC-12`) и синхронизировать документацию (`README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`).

## Зона файлов

- `.github/workflows/quality-gate.yml`
- `.gitignore`
- `README.md`
- `config/runtime-support.json`
- `control-center/.gitignore`
- `control-center/package.json`
- `control-center/pricing-catalog.json`
- `control-center/providers-catalog.json`
- `control-center/scripts/build-ui.mjs`
- `control-center/scripts/mimo-desktop-dispatch.mjs`
- `control-center/scripts/zcode-cli.mjs`
- `control-center/src/core/adapters.mjs`
- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/cli-freshness.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/free-models-radar.mjs`
- `control-center/src/core/mimo-gateway-client.mjs`
- `control-center/src/core/process-supervisor.mjs`
- `control-center/src/core/redaction.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/template-evolution.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/components.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/template.html`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/control-center.test.mjs`
- `desktop/package.json`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `docs/handoff.md`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/ledger/budget-tx.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/permits.mjs`
- `orchestrator/src/ledger/schema.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/runtime/job-object.mjs`
- `orchestrator/src/scheduler/dag-scheduler.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `orchestrator/test/permits-and-recovery.test.mjs`
- `orchestrator/test/scheduler-dag-and-cr.test.mjs`
- `scripts/df.ps1`
- `scripts/install-control-center.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/quality-gate.ps1`
- `spec/СОСТОЯНИЕ.md`
- `tasks/INDEX.md`
- `tasks/T-292-codex-a3-remediation.md`
- `tests/desktop-installer-checks.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка и доказательства (после финальных правок)

- Живой плагин `~/.gemini/config/plugins/df-control-center`: `npm run build` (`dist/app.html` 998 KB) и `npm test` (`35/35 PASS`, `0 fail`, `0 skipped`, вкл. `T-293` и `T-294`).
- Worktree `control-center/`: `npm ci && npm run build && npm test` — `101 packages`, `dist/app.html` 998 KB, `35/35 PASS` (`0 fail`, `0 skipped`).
- Worktree `orchestrator/`: `npm test` — `45/45 PASS` (`0 fail`, `0 skipped`).
- Worktree `desktop/`: `npm test` — `1/1 PASS` (`0 fail`, `0 skipped`).
- Полный `scripts/quality-gate.ps1` в `.worktrees/T-292`: `QUALITY-GATE=PASS` (exit 0; `89` PS-файлов, `kb-check` `27/27`, **33/33** параллельных регрессионных сьюта за `285.2s`, `actionlint`, Gitleaks по working tree, `272` коммитам и всем объектам Git — 0 утечек).
- `git diff --check` в `T-292` — чисто (LF без CRLF/trailing spaces), `.worktrees/main` `git status --short --untracked-files=all` — пусто (`0`).
- Полная матрица закрытия находок (Waves 1–4) зафиксирована в `Аудиты/2026-12-08__План-исправлений-по-аудитам-A3.md`.
