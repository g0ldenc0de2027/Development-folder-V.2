# T-183 — Upgrade df-mcp to 9 Studio tools and add df mcp smoke self-test

Статус: done

## Зона файлов

- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tasks/T-183-premium-mcp-control-plane-v36.md`

## Приёмка

- В `scripts/lib/DfMcp.psm1` версия `df-mcp` обновлена до `1.0.0-v3.6` и добавлены 3 инструмента (`task_list`, `deps_audit`, `profile_list`), доводя набор Control Plane до 9 инструментов.
- В `scripts/df.ps1` добавлена команда `df mcp smoke [-ProjectRoot <dir>] [-Json]`, запускающая реальный stdio JSON-RPC 2.0 цикл `initialize -> notifications/initialized -> tools/list -> tools/call project_brief` с временным индексом вне репозитория.
- `tests/df-mcp-regressions.ps1`, `tests/df-cli-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1` и `tests/quality-gate-regressions.ps1` проходят с кодом `0`.
