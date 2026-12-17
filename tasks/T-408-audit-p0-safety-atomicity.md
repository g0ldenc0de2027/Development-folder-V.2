# T-408 — Remediate Main Audit P0 Safety & Atomicity Findings (I01, I02, I03, I05, B01, B02, B03, R02, K02, K03)

Статус: in_progress

## Зона файлов

- `tasks/T-408-audit-p0-safety-atomicity.md`
- `tasks/INDEX.md`
- `scripts/lib/TempGuard.psm1`
- `scripts/build-desktop-installer.ps1`
- `scripts/install-control-center.ps1`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/df.ps1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/KbIndex.psm1`
- `orchestrator/src/verify/sealed-vault.mjs`
- `orchestrator/test/bug-outbox-publication.test.mjs`
- `orchestrator/test/fixtures/bug-outbox-writer.mjs`
- `docs/bug-outbox.md`
- `tests/desktop-installer-checks.ps1`
- `tests/df-template-feedback-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/kb2-regressions.ps1`

## Приёмка

- `I01 / I03`: `scripts/build-desktop-installer.ps1` + `scripts/lib/TempGuard.psm1` верифицируют владение `desktop-config.json` / `.df-studio-desktop-data.json`, сохраняют пользовательские файлы при uninstall и проверяют границы Git по точным компонентам пути.
- `I02 / I05`: `scripts/install-control-center.ps1` проверяет маркер владения до поиска/остановки процессов (`node.exe` + точный путь `mcp-server.mjs`), использует изолированный каталог `.run.<guid>` с маркером `.df-installer-run-owner` и не трогает чужие `*.staging.*`/`*.prev.*`.
- `B01`: `Restore-DfTemplateRollback` фиксирует `preUpgradeHashes` и `expectedPostHashes` и отклоняет откат (`TEMPLATE_ROLLBACK_CONFLICTS`) без изменения байтов при локальных правках после upgrade (если не задан `-Force`).
- `B02 / B03`: `Restore-DfBackupArchive` проверяет непустой `OutDir` одинаково в `-DryRun` и реальном режиме (`BACKUP_RESTORE_OUTDIR_NOT_EMPTY`) и восстанавливает через соседний staging + swap + journal отката (при блокировке `z.md` оба файла `a.md` и `z.md` остаются нетронутыми).
- `R02`: `BugOutbox` сериализует конкурентную запись через SQLite writer lock (`bugs.json.lock.sqlite`), перечитывает снимок под блокировкой и ограниченно повторяет переименование на Windows.
- `K02 / K03`: `Invoke-KbAcceptDraft` работает под эксклюзивной блокировкой `.kb-write.lock`, валидирует `status`/`projectId`/секреты (идемпотентно при совпадении `RecordId`), использует `CreateNew` и откатывает новый `.md` файл при ошибке записи `catalog.json`.
- Все целевые наборы (`desktop-installer-checks.ps1`, `df-template-feedback-regressions.ps1`, `df-backup-regressions.ps1`, `kb2-regressions.ps1`, `kb-regressions.ps1`, `orchestrator npm test`) и полный `scripts/quality-gate.ps1` проходят со статусом PASS.
