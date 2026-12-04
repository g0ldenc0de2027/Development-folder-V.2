# T-222 — Spec & Lifecycle Engine, Traceability Converge, MCP & 0-byte Backup Fix

Статус: in_progress

## Зона файлов

- `tasks/T-222-spec-lifecycle-engine.md`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/project-viewer-regressions.ps1`

## Приёмка

- Реализован `scripts/lib/SpecEngine.psm1` (`Get-DfLifecycleStates`, `Invoke-DfSpecLint`, `Invoke-DfSpecConverge`, `Get-DfLifecycleStatus`) по профилям риска `Lite / Standard / Full` с проверкой EARS, MoSCoW + RFC 2119, requirement smells, `ASM-` (`verify_by`), структурированных `N/A`, Gherkin `@ID` и матрицы трассируемости с инвалидацией в `STALE`.
- Исправлен `Get-BackupSha256Hex` в `scripts/lib/StudioBackup.psm1` (`[AllowEmptyCollection()]`) для корректного бэкапа 0-байтных файлов; добавлена регрессионная проверка в `tests/df-backup-regressions.ps1`.
- Добавлены режимы `-Spec`, `-SpecConverge`, `-Lifecycle` под `df gate` в `scripts/df.ps1` без увеличения числа 15 верхнеуровневых команд.
- Добавлены 3 read-only MCP-инструмента (`spec_lint`, `spec_converge`, `lifecycle_status`, итого 23 инструмента) в `scripts/lib/DfMcp.psm1` с аудитом и path-containment.
- Добавлены и пройдены `tests/df-spec-checks.ps1` (подключён в `tests/df-cli-regressions.ps1`), `df-backup-regressions.ps1`, `df-mcp-regressions.ps1`, `df-cli-regressions.ps1`, `quality-gate-regressions.ps1`, `df gate -Quick` и `df doctor -Release`.
