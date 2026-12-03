# T-200 — Eliminate pipe deadlocks and harden Handover, Backup, and Profile modules

Статус: done

## Зона файлов

- `tasks/T-200-deadlock-handover-backup-profile.md`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/StudioProfile.psm1`
- `scripts/lib/ProjectVelocity.psm1`
- `tests/df-handover-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-profile-regressions.ps1`
- `tests/project-velocity-regressions.ps1`

## Приёмка

- В `ProjectVelocity.psm1` и `StudioProfile.psm1` исправлен синхронный pipe-deadlock (чтение `ReadToEndAsync()` до `WaitForExit` + `Dispose()`).
- В `ProjectHandover.psm1` поддержаны UTF-16LE/BE и non-UTF-8 файлы без пропуска сканера секретов, расширены паттерны токенов и исключения (`.work/`, `.manus/`, `.idea/`, `.jks`, `.kdbx`, без дублей `MANIFEST.sha256` и TOCTOU, проверка размера до чтения).
- В `StudioBackup.psm1` проверка архива без `.sha256.json` по умолчанию блокируется (`BACKUP_SIDECAR_MISSING`), добавлены потоковый SHA-256, защита от Zip Bomb и NTFS ADS (`:`), а также блок `OutDir` внутри `ExtraPaths`.
- В `StudioProfile.psm1` снимается устаревший `user.signingkey`, блокируется fallback на `--local` в linked worktree без `extensions.worktreeConfig`, добавлена строгая валидация JSON хранилища.
- Все целевые регрессии и `quality-gate` пройдены без ошибок.
