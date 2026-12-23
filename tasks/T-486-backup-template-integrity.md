# T-486 — Harden backup restore/verify and template rollback recovery (R01-R05, R06/R07-P3)

Статус: in_progress

## Зона файлов

- `scripts/lib/StudioBackupHelpers.ps1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/TemplateUpgrade.ps1`
- `tests/df-t486-backup-template-checks.ps1`
- `tests/df-template-feedback-regressions.ps1`
- `tasks/T-486-backup-template-integrity.md`

## Приёмка

- R01: `Enter-BackupTargetLock` обрабатывает `UnauthorizedAccessException` (`ERROR_DELETE_PENDING`) с повтором до `$deadline`; non-`-Force` restore отказывает (`BACKUP_RESTORE_OUTDIR_NOT_EMPTY`) на каталоге с предсуществующими пустыми подкаталогами и не удаляет их; при одновременном отказе swap и rollback возвращается объединённая ошибка (`BACKUP_RESTORE_SWAP_AND_ROLLBACK_FAILED:<primary>|<rollback>`).
- R02: `Test-BackupPublishedTree` принимает `-ExpectedManifestSha256` и проверяет `BACKUP-MANIFEST.json`; `Remove-BackupOwnedFilesOnly` удаляет только файлы с совпадающим текущим SHA-256 (включая манифест), сохраняя файлы с изменённым пользователем содержимым.
- R03: проверка свежести/RPO в `StudioBackup.psm1` проверяет валидность даты, отклоняет некорректные/будущие `createdAtUtc` и учитывает расхождение с временем архива.
- R04 + R05: повторный `Restore-DfTemplateRollback` с тем же `$BackupId` при журнале `failed_partial`/`in_progress` не пропускает восстановление и не перезаписывает `pre-rollback` snapshot; `Restore-TfPendingUpgradeJournal` для `rollback` учитывает `$stageDir` и сверяет SHA-256 перед удалением `addedFiles` (если не `-Force`); legacy-бэкапы без `targetOriginSha256` и `lastUpgradeBackupId` завершаются отказом (`TEMPLATE_ROLLBACK_LEGACY_LINEAGE_UNVERIFIED`) без `-Force`.
- R06/R07-P3: атомарное однократное чтение байтов/хеша манифеста и сверка метаданных.
- Проверка: `tests/df-backup-regressions.ps1`, `tests/df-template-feedback-regressions.ps1` и новый `tests/df-t486-backup-template-regressions.ps1` = PASS; LF EOL; `TASK-SCOPE=PASS`; `WORKTREE-AUDIT=PASS`.
