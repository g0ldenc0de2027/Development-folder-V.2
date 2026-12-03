# T-190 — Accelerate df gate -Quick (<3s AST, JSON, KB, MCP smoke) and sync Studio OS 1.0.0-v3.7 release

Статус: in_progress

## Зона файлов

- `tasks/T-190-fast-quick-gate-and-release-v37.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`

## Приёмка

- Команда `df gate -Quick` в `scripts/df.ps1` переведена с полного `kb-regressions.ps1` (>2 мин) на быструю проверку AST всех файлов PowerShell (`scripts/`, `tests/`), JSON-валидацию манифестов (`config/`, `rules/policy-lock.json`, `knowledge/catalog.json`), `kb check` и живой `df mcp smoke -Json`, выполняясь за считанные секунды.
- Версия CLI (`scripts/df.ps1`) и MCP-сервера (`scripts/lib/DfMcp.psm1`) унифицирована на `1.0.0-v3.7`.
- `CHANGELOG.md`, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и двуязычные руководства RU/EN синхронизированы с `1.0.0-v3.7` без нарушения инвариантов `quality-gate-regressions.ps1` и `df-docs-and-gc-regressions.ps1`.
- Регрессии `df-cli-regressions.ps1` проверяют `df gate -Quick -Json` и версию `1.0.0-v3.7`, а полный `quality-gate` и `df doctor -Release` зелёные.
