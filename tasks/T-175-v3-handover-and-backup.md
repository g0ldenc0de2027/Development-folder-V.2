# T-175 — V3 Phase 4A: df handover client delivery engine and df backup verify

Статус: in_progress

## Зона файлов

- `tasks/T-175-v3-handover-and-backup.md`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/df.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- Реализован модуль `scripts/lib/ProjectHandover.psm1` (`Export-DfHandoverPack`): очищенный экспорт клиентского пакета (`<name>-handover.zip`, `HANDOVER-DOSSIER.md`, `HANDOVER-MANIFEST.json`, `MANIFEST.sha256`), исключение внутренних AI-инструкций, `.git`/`.worktrees`/`.index`, секретов и V2 control-plane артефактов, fail-closed блокировка на секреты, крупные файлы, небезопасные пути и выход в источник.
- Реализован модуль `scripts/lib/StudioBackup.psm1` (`Invoke-DfBackupRun`, `Test-DfBackupArchive`): SHA-256 архив состояния Control Plane + `-ExtraPaths`, sidecar `.sha256.json`, распаковка с защитой от zip-slip и полной верификацией целостности всех файлов.
- Команды `df handover` и `df backup run|verify` встроены в `scripts/df.ps1` (`help` расширен до 13 команд).
- Все профильные и сквозные регрессии (`df-handover`, `df-backup`, `df-cli`, `df-mcp`, `df-factory`, `kb2`, `kb`, `quality-gate`) проходят с кодом `0`.
