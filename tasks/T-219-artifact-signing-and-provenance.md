# T-219 — Криптографическая подпись артефактов ECDSA P-256 и provenance (`StudioSigning.psm1`)

Статус: done

## Зона файлов

- `scripts/lib/StudioSigning.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `tests/df-signing-checks.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-219-artifact-signing-and-provenance.md`

## Приёмка

- Создан модуль `scripts/lib/StudioSigning.psm1` (`New-DfSigningKeyPair` с запретом генерации ключей внутри Git-репозитория, `New-DfArtifactSignature` `ECDSA-P256-SHA256`, `Test-DfArtifactSignature` с `FixedTimeEquals`).
- В `Export-DfHandoverPack` (`df handover`) и `Invoke-DfBackupRun`/`Test-DfBackupArchive` (`df backup`) добавлена опциональная подпись/проверка `.sig.json` и фиксация `keyFingerprintSha256`; добавлены подкоманды `df backup keygen|sign|verify-sig` и MCP-инструмент #19 `artifact_verify_signature`.
- Регрессии `df-backup` (включая `df-signing-regressions.ps1`), `df-handover`, `df-mcp`, `df-cli`, `project-viewer` и `df gate -Quick` проходят без ошибок.
