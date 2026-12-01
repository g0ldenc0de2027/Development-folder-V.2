# T-174 — V3 Фаза 3: MCP Control Plane (`df-mcp`), адаптеры агентов и фабрика проектов `df new`

Статус: in_progress
Источник: Вариант 2 / V3 Фаза 3 (полная реализация AI-Native MCP Control Plane, синхронизатора адаптеров и полиглот-генератора проектов `df new`).

## Зона файлов

- `config/project-profiles.json`
- `scripts/df-mcp.cmd`
- `scripts/df-mcp.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/df.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-factory-regressions.ps1`
- `tasks/T-174-v3-mcp-and-project-factory.md`

## Приёмка

- Реализован stdio JSON-RPC 2.0 MCP сервер `scripts/df-mcp.ps1` (`scripts/df-mcp.cmd` + `scripts/lib/DfMcp.psm1`) с инструментами `project_brief`, `kb_recall`, `kb_graph`, `kb_capture_draft`, `task_get_context` и `gate_run`, принудительными проверками NDA/ACL/бюджета байт, запретом автозаписи от `cron` (`retain_cron: false`) и локальным JSONL-журналом аудита в `.index/mcp-audit.jsonl`.
- Реализована команда `df mcp start|manifest` и синхронизатор тонких адаптеров `df agents sync` (`CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/00-core.mdc`) с привязкой к каноническому `policy-lock.json` и режимом `-DryRun`.
- Реализована фабрика полиглот-проектов `df new` (`scripts/lib/ProjectFactory.psm1` + `config/project-profiles.json`) с 5 профилями (`ts-web`, `py-api`, `go-service`, `flutter-app`, `docker-infra`), классами `C1/C2/C3`, NDA-уровнями (`public`, `private-cloud-ai-ok`, `strict-local-only`), `mise.toml`, `.devcontainer`, адаптивным CI workflow, чистым `git init main` без примеси Control Plane V2 и режимом `-DryRun`.
- Пройдены `tests/df-mcp-regressions.ps1`, `tests/df-factory-regressions.ps1`, `tests/df-cli-regressions.ps1`, `tests/kb2-regressions.ps1`, `tests/kb-regressions.ps1` и `tests/quality-gate-regressions.ps1`.
