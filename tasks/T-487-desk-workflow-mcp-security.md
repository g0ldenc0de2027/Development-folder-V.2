# T-487 — Harden OperatorDesk, StudioWorkflow, ProjectVelocity, and df-mcp guards (DESK-01..05, WF-01..03, VEL-01, MCP-02..04, MCP-P2-1)

Статус: in_progress

## Зона файлов

- `scripts/lib/OperatorDeskCore.ps1`
- `scripts/lib/OperatorDeskDispatch.ps1`
- `scripts/lib/OperatorDeskLifecycle.ps1`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/lib/ProjectVelocity.psm1`
- `scripts/df-mcp.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `tests/df-t487-desk-workflow-mcp-checks.ps1`
- `tests/df-desk-checks.ps1`
- `tests/project-velocity-regressions.ps1`
- `tasks/T-487-desk-workflow-mcp-security.md`

## Приёмка

- DESK-01: `Invoke-DfDeskCollectResponse` валидирует строгий формат `DispatchId` и каноническое удержание пути внутри `$threadDir\dispatches\`.
- DESK-02: `Export-DfDeskThreadToGit` блокирует экспорт при живом статусе `STOPPED`/`KILLED`/`CANCELLED` или решении `KILL_SWITCH` (`DESK_EXPORT_BLOCKED_KILL_SWITCH`).
- DESK-03: `Invoke-DfDeskPurge` не удаляет живые SQLite `-wal`/`-shm` напрямую и оборачивает очистку staged-каталогов в транзакционный `try/catch`.
- DESK-04: `OperatorDeskDispatch.ps1` блокирует облачных вендоров в режиме `strict-local-only`, не пропускает null/пустые KB pin hash, отклоняет leaf symlink/reparse при чтении KB и проверяет `DISPATCH` approval когда требуется.
- DESK-05: `Assert-DfDeskSafeDataRoot` распознаёт `OneDrive - Personal`, `OneDrive - *`, `Dropbox`, `Google Drive`, `iCloudDrive`, `Box Sync`, `YandexDisk`, `MEGA`.
- WF-01: `Test-DfGateChecksAggregate -Checks @()` возвращает `status = 'NOT_COVERED'`, `passed = $false`, `total = 0`.
- WF-02: `Invoke-DfTestOracleAudit` сканирует `.mjs`/`.cjs`/`.js`/`.ts`/`.tsx`/`.jsx` и отклоняет фиктивные `Write-Output 'PASS: fake'` без реальных проверок/ассертов.
- WF-03: `Test-DfHighTrustChange` канонизирует пути (`src/../rules/policy-lock.json`, `/scripts/quality-gate.ps1`) и трактует выход `..` как high-trust до проверки префиксов.
- VEL-01: `ProjectVelocity.psm1` исправляет `-P 0.50` -> `-Percentile 50` и сохраняет `ownerMinutes` в `Read-ProjectWorklog`.
- MCP-02..04, MCP-P2-1: fail-closed SHA-256 pinning `capability-map.json` на `initialize`/`tools/list`/`tools/call`, каноническое удержание путей в `gate_run`, привязка сессии/проекта для `orch_*`/`design_*`, строгий парсер `ConvertTo-McpStrictBool`, безопасный JSON-RPC stdout framing и retry при конкурентной записи JSONL-аудита.
- Проверка: `df-desk-checks.ps1`, `df-mcp-regressions.ps1`, `df-workflow-checks.ps1`, `project-velocity-regressions.ps1` (включая `df-t487-desk-workflow-mcp-checks.ps1`) = PASS; LF EOL; `TASK-SCOPE=PASS`; `WORKTREE-AUDIT=PASS`.
