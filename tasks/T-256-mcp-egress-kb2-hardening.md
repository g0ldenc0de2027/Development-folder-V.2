# T-256 — Harden df-mcp egress/NDA, KbIndex least-privilege/WAL locking, KbIngest, and kb.ps1

Статус: in_progress

## Зона файлов

- `scripts/lib/DfMcp.psm1`
- `scripts/df-mcp.ps1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbIngest.psm1`
- `scripts/kb.ps1`
- `scripts/lib/StudioWorkflow.psm1`
- `tests/df-mcp-regressions.ps1`
- `tests/kb-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tests/df-ingest-checks.ps1`
- `tasks/T-256-mcp-egress-kb2-hardening.md`

## Приёмка

- `DfMcp.psm1` определяет egress-класс из серверного реестра, унифицирует NDA-enum `'public'` и усиливает cron-guard (`DF_CRON_CONTEXT`/`KB_CRON_CONTEXT`/`RETAIN_CRON`, `scheduler`); `StudioWorkflow.psm1` выставляет дефолт `'strict-local-only'`; `df-mcp.ps1` сохраняет JSON-RPC `id` в error-ответах.
- `KbIndex.psm1` переводит дефолт `CallerRole` на `'role:reader'`, запрещает `-AllowRestricted` не-владельцу, добавляет межпроцессный `.lock` и безопасную замену SQLite WAL/SHM и выравнивает `Assert-KbNoSecret`.
- `KbIngest.psm1` проверяет секреты до 60k-усечения и декодирует PDF hex-имена (`#XX`) + `FlateDecode`-потоки.
- `scripts/kb.ps1` добавляет `-IncludeDraft`, расширенный `kb doctor` (валидация общей БЗ, `sourceCollectionId`, drift `policy-lock.json`, `Assert-SupportedVolume` до I/O, `inboxPending`), сверку `project_id` vs `projectId`, `KB_DEBUG=1`, `verify-runtime` внутри `try` и lookbehind в `Assert-NoObviousSecret`.
- Все регрессионные сьюты (`df-mcp-regressions.ps1`, `kb-regressions.ps1`, `kb2-regressions.ps1`, `df-ingest-checks.ps1`, `df-workflow-checks.ps1`, `df-cli-regressions.ps1`), `df mcp smoke` и `scripts/quality-gate.ps1` завершаются с `PASS`.
