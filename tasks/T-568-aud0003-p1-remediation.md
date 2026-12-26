# T-568 — Close Remaining 11 Verified AUD-0003 P1 Findings

- **Статус**: `done`
- **Ветка**: `task/T-568-aud0003-p1-remediation`
- **Цель**: Закрыть оставшиеся `11` подтверждённых `P1`-находок из `AUD-0003` (первые 3 из 14 закрыты в `T-564`) с Red→Green регрессионными тестами: `spec-studio` (`BL-0001` corrupt baseline guard), `workspace-picker` (запрет перезаписи существующего каталога/`origin`), `ai-dialog` (fail-closed на битом файле + явный отказ пустого пути + честный `create_ticket`), `backup-handover` (запрет тихого отброса запятых и `>16` SQLite-путей), `pr-release-gate` (`SKIPPED/NEUTRAL != SUCCESS` + двойная проверка `headRefOid` TOCTOU), `desktop/src/main.mjs` (`activeJobs` контракт UI), `commercial-ideas-panel` (персистентный handoff в `localStorage`), `code-graph-panel` (`projectDir`, метка проекта, inline-ошибка), `mcp-installer-plan` (реальный путь Antigravity `.gemini/config/mcp_config.json`).

## Зона файлов

- `tasks/T-568-aud0003-p1-remediation.md`
- `tasks/INDEX.md`
- `control-center/package.json`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/modules/workspace-picker.mjs`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/core/mcp-installer-plan.mjs`
- `control-center/src/ui/views/commercial-ideas-panel.mjs`
- `control-center/src/ui/views/create-project-view.mjs`
- `control-center/src/ui/views/code-graph-panel.mjs`
- `control-center/test/mcp-hygiene-installer.test.mjs`
- `control-center/test/aud0003-p1-remediation.test.mjs`
- `desktop/src/main.mjs`

## Критерии приёмки

- [ ] Все `11` подтверждённых `P1`-находок `AUD-0003` исправлены без тихих заглушек и потерь данных.
- [ ] `control-center/test/aud0003-p1-remediation.test.mjs` добавлен в `control-center/package.json` (`scripts.test`) и не содержит буквальных секретных строк.
- [ ] `ds:check`, `ds:audit 10.0/10 [PREMIUM]`, `build`, `verify-layer-boundaries`, `verify-no-shelfware --mode block`, Codex cross-review, pre-push и Hosted CI зелёные.
