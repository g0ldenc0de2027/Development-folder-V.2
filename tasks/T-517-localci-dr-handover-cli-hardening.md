# T-517 — localci dr handover cli hardening

Статус: done

## Зона файлов

- `scripts/lib/DfCliCommands.ps1`
- `scripts/lib/HandoverGuards.ps1`
- `scripts/lib/KbIngest.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/local-ci/sandbox.ps1`
- `tasks/T-517-localci-dr-handover-cli-hardening.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-ingest-checks.ps1`

## Приёмка

- Закрыты `KMI-001` / `KMI-004` / `KMI-010` (`sandbox.ps1` поддерживает исходную раскладку `scripts/local-ci` и установленную `2. INFO/Улучшения/Local-CI`, не-default ветки, валидацию до создания каталогов и уборку staging в `finally`).
- Закрыт `KMI-002` (`Test-DfDecommissioningReadiness` проверяет `status=pass`, `errorCount=0`, `findings` и валидный `archiveSha256`/`files`, отвергает тривиальные заглушки JSON).
- Закрыт `KMI-003` (`df backup run -SqlitePaths` прокидывает `SqliteDbSnapshots`; `drill` честно возвращает `sqliteCovered`, `excludedSqliteCount`, `restoredSqliteSnaps` при сохранении совместимости `rpoTargetOk`).
- Закрыт `KMI-008` (`KbIngest.psm1` использует строгий UTF-8 и падает fail-closed с `KB_INGEST_INVALID_UTF8` вместо тихого `U+FFFD`).
- Закрыты остаток `WBD-001` (`df pr safeguards -ProjectRoot` перепривязывает `$repoCfg`/`$repoSlug` из целевого проекта) и `WBD-002` (`df gate -Full -Json` безопасно захватывает stdout/stderr и отдаёт валидный JSON).
- Независимое ревью **Kimi (`k3.2-flash`)**: все 3 замечания устранены (`HandoverGuards` совместимость с реальным `Test-DfCleanRoomHandover`, `DfCliCommands` `ErrorActionPreference='Continue'` вокруг `2>&1`, `StudioBackup` обратная совместимость `rpoTargetOk`).
