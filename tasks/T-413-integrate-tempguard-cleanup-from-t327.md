# T-413 — Integrate TempGuard owned temp cleanup across CLI, Handover, Backup, Factory, and TemplateFeedback (from T-327)

Статус: merged

## Зона файлов

- `tasks/T-413-integrate-tempguard-cleanup-from-t327.md`
- `tasks/INDEX.md`
- `scripts/df.ps1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/TemplateFeedback.psm1`
- `tests/df-cli-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-template-feedback-regressions.ps1`

## Приёмка

- Интегрированы `New-DfOwnedTempDirectory` / `New-DfOwnedPublicationDirectory` / `Remove-DfOwnedTempDirectory` из `TempGuard.psm1` в `scripts/df.ps1` (`mcp smoke`), `ProjectHandover.psm1` (`Test-DfCleanRoomHandover`, `Export-DfHandoverPack`), `StudioBackup.psm1` (`Invoke-BackupArchiveVerification`, `Restore-DfBackupArchive`, `Test-DfBackupRestoreDrill`), `ProjectFactory.psm1` (`New-DfProjectScaffold`), `TemplateFeedback.psm1` (`Copy-DfTemplateClone`) с сохранением всех правок волн `T-408`/`T-410`/`T-411`.
- Перенесены регрессионные проверки сбоя/блокировки очистки во все 5 тестовых наборов (`df-cli-regressions.ps1`, `df-handover-regressions.ps1`, `df-backup-regressions.ps1`, `df-factory-regressions.ps1`, `df-template-feedback-regressions.ps1`).
- Все 6 целевых PowerShell-наборов, `df task audit`, `verify-task-scope.ps1` и полный `quality-gate.ps1` проходят со статусом PASS.
