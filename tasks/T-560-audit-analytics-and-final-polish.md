# T-560 — Wave 5: «Статистика и динамика аудитов по проектам» + Final Polish

- **Статус**: `done`
- **Ветка**: `task/T-560-audit-analytics-and-final-polish`
- **Цель**: Добавить модуль «Статистика и динамика аудитов по проектам» (DF Design Studio `telemetry-finops` DNA + 7/7 UISpec, SQLite `audit_runs` + `audit_run_findings`, чистая L1a аналитика с Health Score 0–100, дельтой `fixed`/`new`/`regressed`/`persisting`, портфелем проектов, 4 SVG-диаграммами на `--df-*` токенах без inline `style=`, экспортом отчётов HTML/PDF + Markdown + JSON, подвкладкой в Advanced и KPI-карточкой в Minimal), а также закрыть оставшиеся мелкие хвосты в `mcp-installer-plan.mjs`, `docs/rules-coverage.md` и PowerShell-модулях.

## Зона файлов

- `tasks/T-560-audit-analytics-and-final-polish.md`
- `tasks/INDEX.md`
- `config/pure-l1a-manifest.json`
- `control-center/design-system/audit-analytics.dna.json`
- `control-center/design-system/audit-analytics.uispec.json`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/audit-analytics-logic.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/test/audit-analytics.test.mjs`
- `control-center/src/ui/views/audit-analytics-view.mjs`
- `control-center/src/ui/views/improvement-journal-view.mjs`
- `control-center/src/ui/views/minimal-mode-view.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/styles.css`
- `control-center/package.json`
- `control-center/src/core/mcp-installer-plan.mjs`
- `docs/rules-coverage.md`
- `scripts/lib/GitIdentity.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/DfCliDeskOrch.ps1`

## Критерии приёмки

- [x] В `control-center/design-system/` зафиксированы контракты `audit-analytics.dna.json` (`telemetry-finops`) и `audit-analytics.uispec.json` (`design_validate_uispec` 7/7 PASS, `design_audit` 10.0/10 PREMIUM).
- [x] Обратно-совместимые таблицы `audit_runs` и `audit_run_findings` добавлены в `improvement-journal-store.mjs` (`CREATE TABLE IF NOT EXISTS`, `BEGIN IMMEDIATE`).
- [x] Чистая L1a `audit-analytics-logic.mjs` реализует Health Score (`0–100`, grade `A–F`), дельту (`fixed`/`new`/`regressed`/`persisting`), портфель проектов, 4 SVG-диаграммы без inline `style=` и экспорт отчётов `html`/`markdown`/`json` с редакцией секретов.
- [x] Подвкладка «Статистика аудитов» в `improvement-journal-view.mjs`, KPI-карточка в `minimal-mode-view.mjs` и `audit-analytics-view.mjs` проходят `ds:audit 10.0/10 [PREMIUM] (0 blockers)`.
- [x] Закрыты хвосты `mcp-installer-plan.mjs`, `docs/rules-coverage.md`, `GitIdentity.psm1`, `StudioBackup.psm1`, `DfMcpToolCall.ps1`/`DfMcp.psm1`, `DfCliDeskOrch.ps1`.
- [x] `ds:check`, `ds:audit` (40 UI-модулей `10.0/10`), `build` (`<= 1,386,677 B`), `control-center`, `orchestrator`, `desktop` тесты, кросс-ревью `qodercli`, `quality-gate.ps1` и Hosted CI зелёные.
