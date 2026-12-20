# T-450 — Audit A3 Remediation Wave A: Backup Safety (P0 `R01`, `R02`, `R03`, `R06`, `R07`) & Portfolio Registry (`P01`, `P02`)

Статус: merged

## Зона файлов

- `tasks/T-450-audit-waveA-backup-r01-r07-portfolio-p01-p02.md`
- `tasks/INDEX.md`
- `scripts/lib/StudioBackupHelpers.ps1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/DfCliCommands.ps1`
- `control-center/design-system/portfolio-registry.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/ui/views/operator-desk-view.mjs`
- `control-center/test/design-system.test.mjs`
- `tests/df-backup-regressions.ps1`

## Приёмка

- **R01 (P0):** Снятие снимка `$initialTarget` перенесено до распаковки; добавлен межпроцессный lockfile (`Enter-BackupTargetLock`) вокруг публикации; путь без `-Force` никогда не переходит в разрушительную ветку `replace_existing`.
- **R02 (P1):** Добавлена полная SHA-256 верификация каждого файла после публикации (`Test-BackupPublishedTree`), а при сбое в `create_new` удаляются только собственные файлы архива (`Remove-BackupOwnedFilesOnly`) без сноса посторонних данных.
- **R03 (P1):** Введена единая двусторонняя функция инвентаризации (`Get-DfBackupStudioInventory`, включая `AGENTS.md`, `.etalon.json` и опциональный `inbox`), добавлены поля `snapshotMatch`, `archiveAgeSec`, `diff.{added,modified,deleted}` и флаг `-Strict` в `Test-DfBackupRestoreDrill` / `df backup drill`; телеметрия проброшена в `backup-handover.mjs` и `operator-desk-view.mjs`.
- **R06 (P2):** Асинхронное вычитывание stdout/stderr с общим таймаутом `SqliteSnapshotTimeoutMs` в `VACUUM INTO`.
- **R07 (P1):** Расширение `.lock` убрано из глобальных исключений; сохраняются `Cargo.lock`, `uv.lock`, `poetry.lock`, исключаются только известные runtime-блокировки с явным `skippedCount` и `skippedPreview`.
- **P01–P02 (P1):** В `portfolio-registry.mjs` добавлен строгий загрузчик (`readPortfolioRegistryStrict`: различие `ENOENT`, `PORTFOLIO_CORRUPT_REGISTRY`, `PORTFOLIO_UNSUPPORTED_SCHEMA`, `PORTFOLIO_SIZE_LIMIT_EXCEEDED`), pre-write проверка UTF-8 лимита `1 MiB` и межпроцессная блокировка `withExclusiveFileLock` (0 потерь в тесте 10 параллельных процессов).
- Все проверки (`df-backup-regressions.ps1`, `design-system.test.mjs`, `npm test`, `AT-DS-11`, `df-architecture-checks.ps1`, `pre-push` и GitHub CI) PASS.
