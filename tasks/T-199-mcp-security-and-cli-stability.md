# T-199 — Harden df-mcp security/protocol, df.ps1 clean exits, and agents sync

Статус: done

## Зона файлов

- `tasks/T-199-mcp-security-and-cli-stability.md`
- `scripts/lib/DfMcp.psm1`
- `scripts/df-mcp.ps1`
- `scripts/df.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- В `DfMcp.psm1` зафиксирован серверный приоритет `DefaultCallerProjectId`/`DefaultCallerRole` (исключён обход ACL и `retain_cron=false`), включён fail-closed `try/catch` внутри `Invoke-McpToolCall`, `Invoke-McpRequest` (JSON-RPC 2.0) и `df-mcp.ps1`.
- `gate_run` проверяет `rules/policy-lock.json` и каталог БЗ без записи на диск; `project_scaffold_preview` использует уникальный подкаталог `%TEMP%`; `project_brief` возвращает `branch`/`head`; `task_get_context` возвращает `acceptance`; `Invoke-DfAgentsSync` учитывает контекст эталона vs продуктового репо.
- В `df.ps1` исправлен чистый выход `df mcp start`/`df viewer start` под StrictMode (`Test-Path Variable:LASTEXITCODE`), добавлен `-Json` в `df kb capture`, защищён `ConvertFrom-Json` в `df doctor`, обновлена справка `df help kb`.
- `df-mcp-regressions.ps1`, `df-cli-regressions.ps1`, `df doctor -Release` и `quality-gate` пройдены без ошибок.
