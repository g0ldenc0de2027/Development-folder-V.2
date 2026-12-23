# T-509 — Rollup 1: Core Tests, Design System & Studio Hardening

Статус: done

## Цель
Консолидация 9 актуальных Draft PR (`#409`, `#410`, `#411`, `#412`, `#415`, `#416`, `#418`, `#424`, `#428`) поверх `main @ 6f5b75d` без регрессий `T-502..T-508`, `T-472` и `T-496`.

## Состав
- `#409` (`T-461`): проверка committed SQLite WAL строк при live backup
- `#410` (`T-462`): подетальные MCP-ошибки и изоляция ARBITER seed
- `#411` (`T-463`): Quick Capture Unicode labels
- `#412` (`T-465`): дизайн-гейт и паритет CLI help с dispatch
- `#415` (`T-468`): проверка `schemaPattern` + атомарная регистрация модулей (с сохранением SSOT `tool-auth-policy.mjs`)
- `#416` (`T-469`): валидация DTCG-путей и preview тем без записи
- `#418` (`T-471`): отчёт о stale plans после lock timeout
- `#424` (`T-477`): read-only design previews
- `#428` (`T-481`): сохранение inbox claims и разрешение конкурирующих решений

## Зона файлов
- `control-center/design-system/portfolio-registry.mjs`
- `control-center/design-system/synthesizer.mjs`
- `control-center/design-system/variables-importer.mjs`
- `control-center/src/core/shared-kb-inbox.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/test/design-system.test.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `control-center/test/todo-planner.test.mjs`
- `scripts/df.ps1`
- `scripts/lib/DesignEngine.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `tasks/T-461-live-wal-backup.md`
- `tasks/T-462-mcp-contract-checks.md`
- `tasks/T-463-unicode-capture.md`
- `tasks/T-465-help-parity.md`
- `tasks/T-468-schema-pattern.md`
- `tasks/T-469-dtcg-import.md`
- `tasks/T-471-plan-conflict.md`
- `tasks/T-477-design-preview.md`
- `tasks/T-481-inbox-race.md`
- `tasks/T-509-core-design-studio-hardening-rollup.md`
- `tests/design-preview-contract.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-design-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-help-parity.ps1`
- `tests/df-mcp-regressions.ps1`

## Критерии приёмки
- Все 9 консолидированных PR (`#409`..`#412`, `#415`, `#416`, `#418`, `#424`, `#428`) перенесены без регрессий `T-502..T-508`, `T-472`, `T-496`.
- Проверки `df-architecture-checks`, `df-docs-and-gc-regressions`, `df-design-regressions`, `df-mcp-regressions` и `control-center` `npm run verify` зелёные.

## Проверка
- `tests/df-architecture-checks.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-design-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `control-center`: `npm ci --ignore-scripts && npm run ds:generate && npm run verify`
