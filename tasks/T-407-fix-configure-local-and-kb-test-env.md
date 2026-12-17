# T-407 — Fix configure-local.ps1 StrictMode Array Wrapping & Isolate Fixture ETALON_KNOWLEDGE_BASE Tests

Статус: in_progress

## Зона файлов

- `tasks/T-407-fix-configure-local-and-kb-test-env.md`
- `scripts/github/configure-local.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/kb2-regressions.ps1`

## Приёмка

- `scripts/github/configure-local.ps1 -IdentityOnly` корректно сохраняет массив `$profileJson` при однострочном выводе `gh api user` под `Set-StrictMode -Version Latest`.
- `tests/df-mcp-regressions.ps1` и `tests/kb2-regressions.ps1` временно изолируют фикстурные проверки `.etalon.json` и отрицательную проверку ненастроенной shared KB от хостовой `ETALON_KNOWLEDGE_BASE`, сохраняя её восстановление и live-проверку `Resolve-KbSharedRoot`.
- Все 3 проверки и полный `git push` (с полным `quality-gate.ps1`) проходят при выставленной в ОС переменной `ETALON_KNOWLEDGE_BASE`.
