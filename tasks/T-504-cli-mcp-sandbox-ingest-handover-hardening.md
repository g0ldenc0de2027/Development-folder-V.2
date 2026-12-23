# T-504: CLI, MCP, Sandbox, Ingest, Handover, Backup & PR Safeguards Hardening

| Поле | Значение |
|---|---|
| Статус | done |
| Исполнитель | Kimi (`k3.2-flash`) + Lead (Antigravity, `WBD-001` & verification) |
| База | `main` |

## Цель
Укрепить отказоустойчивость и fail-closed поведение в `df.ps1`, `df-mcp.ps1`, `HandoverGuards.ps1`, `KbIngest.psm1`, `StudioBackup.psm1`, `local-ci/sandbox.ps1` и (после слияния PR #408) честную оценку `df pr safeguards` (`WBD-001`) в `scripts/lib/DfCliCommands.ps1`.

## Зона файлов
- `scripts/df-mcp.ps1`
- `scripts/df.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/lib/HandoverGuards.ps1`
- `scripts/lib/KbIngest.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/local-ci/sandbox.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-ingest-checks.ps1`
- `tests/df-mcp-regressions.ps1`
- `tasks/T-504-cli-mcp-sandbox-ingest-handover-hardening.md`

## Изменения
- Усиления Kimi в CLI/MCP/sandbox/ingest/handover/backup и сопутствующие регрессионные проверки.
- `WBD-001`: после слияния PR #408 (`T-460`) в `DfCliCommands.ps1` добавляется строгая проверка всех условий в `$safeguardsPassed` (`accountMatchesPolicy`, `publicProfileEmailHidden`, `githubEmailApiScope`, `allEmailsVerified`, `activeRulesetCount`, `squashOnlyConfigured`) и статус `degraded` при недоступности `gh`.

## Проверка
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-ingest-checks.ps1`
- `scripts/verify-tracked-eol.ps1`
