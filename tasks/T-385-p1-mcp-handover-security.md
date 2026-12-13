# T-385 — P1 security hardening (MCP ACL/path confinement, KB promotion sanitizer, ZIP shadowing and pre-extract sig check)

Статус: in_progress

## Зона файлов

- `tasks/T-385-p1-mcp-handover-security.md`
- `scripts/df-mcp.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/StudioBackup.psm1`
- `tests/df-mcp-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-signing-checks.ps1`

## Приёмка

- `P1-01` (`KbIndex.psm1`, `DfMcp.psm1`): запрет promotion для `restricted`/`project-confidential`, проверка project ACL, подключение `Test-KbSanitizedRecord`, запрет подмены `sharedRoot` клиентом на `$projectRoot` или произвольные каталоги + регрессии в `tests/df-mcp-regressions.ps1` и `tests/kb2-regressions.ps1`.
- `P1-02` (`df-mcp.ps1`, `DfMcp.psm1`): включение `artifact_verify_signature` и `lifecycle_status` в `$requiresFullBinding`, изоляция внешних путей через `Assert-McpAllowedPath` + параметр `-AllowedExternalRoots`, ограничение `trustedApprovalKeysPath` ролью `role:owner` + регрессии в `tests/df-mcp-regressions.ps1`.
- `P1-03` (`ProjectHandover.psm1`, `StudioBackup.psm1`): блокировка дубликатов записей ZIP (`CLEANROOM_DUPLICATE_ENTRY`), `[IO.FileMode]::CreateNew`, блокировка NTFS ADS (`:`), проверка отцепленной ECDSA-подписи ДО создания/распаковки temp-каталога ZIP + регрессии в `tests/df-handover-regressions.ps1` и `tests/df-backup-regressions.ps1`.
- Целевые сьюты (`df-mcp`, `kb2`, `df-handover`, `df-backup`) и `scripts/quality-gate.ps1` проходят (exit 0), `catalogSha256` в `config/capability-map.json` не нарушен.
