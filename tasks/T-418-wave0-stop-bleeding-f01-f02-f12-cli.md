# T-418 — Wave 0 Stop-Bleeding: F01 Safe Restore, F02 ARBITER SHA Guard, F12 Tri-State Telemetry, df orch CLI Fix & State Parity

Статус: in_progress

## Зона файлов

- `tasks/T-418-wave0-stop-bleeding-f01-f02-f12-cli.md`
- `tasks/INDEX.md`
- `scripts/df.ps1`
- `scripts/lib/StudioBackup.psm1`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/auto-calibrate-telemetry.mjs`
- `control-center/test/control-center.test.mjs`
- `orchestrator/src/ledger/schema.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `tests/df-backup-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- `scripts/df.ps1` (`Parse-CliTokens`): вызов `df orch status` / `df orch verify-chain` и любых команд без дополнительных флагов корректно нормализует пустой список токенов и не падает с ошибкой свойства `Count` в `Set-StrictMode -Version Latest` (`tests/df-cli-regressions.ps1`).
- `control-center` (`F12 / A22`): `summarizeTokenCraftDb` при `recentLimit=0` возвращает `recentRuns: []`, а отсутствующий `exit_code` (включая строки из `savings_events`) передаётся как `exitCode: null` и `exitState: 'unknown'` вместо `0`; `readAutoCalibrateSummary` при отсутствии обязательных таблиц/колонок или ошибке чтения возвращает `available: false`, `schemaComplete: false` и `sourceState: 'incomplete'|'unreadable'` вместо `ready` (`control-center/test/control-center.test.mjs`).
- `scripts/lib/StudioBackup.psm1` + `scripts/df.ps1` (`F01 / A01-A03`): `Restore-DfBackupArchive` формирует детерминированный `plan` (`createCount`, `overwriteCount`, `removeCount`, `removedPaths`, `planHash`), блокирует тихое удаление посторонних файлов без явного `-AllowDeleteExtraneous` (`BACKUP_RESTORE_EXTRANEOUS_FILES_BLOCKED`), проверяет неизменность цели перед переключением (`BACKUP_RESTORE_TARGET_CHANGED`), блокирует архив внутри `OutDir` (`BACKUP_RESTORE_ARCHIVE_INSIDE_OUTDIR`) и незавершённый журнал (`BACKUP_RESTORE_PENDING_JOURNAL`), выполняет post-verify с автооткатом при сбое и поддерживает `-KeepPrevious` (`tests/df-backup-regressions.ps1`).
- `orchestrator` (`F02 / A04-A05`): таблица `reviews` дополнена миграцией `base_sha`, а `evaluateReviewValidity` / `recordReview` / `computeDerivedTaskStatus` единым предикатом проверяют соответствие активному назначению, `task.head_sha`, `task.base_sha`, `diffDigest`, изоляции контекста, порогу независимости и конфликту `eventId`; при новой попытке или смене `headSha` прежние `APPROVE`-отзывы помечаются `SUPERSEDED` (`orchestrator/test/arbiter-ledger.test.mjs`).
- `spec/СОСТОЯНИЕ.md`: устранено расхождение числа команд CLI (`22`), уточнён фактический статус `df design` и зафиксированы контуры `T-416`, `T-417` и `T-418` с мораторием Feature Freeze на Волны 0–1; пройдены `df-backup-regressions.ps1`, `df-cli-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `orchestrator` `npm test`, `control-center` (`npm run ds:check`, `npm run build`, `npm test`), `verify-task-scope.ps1` и `quality-gate.ps1`.
