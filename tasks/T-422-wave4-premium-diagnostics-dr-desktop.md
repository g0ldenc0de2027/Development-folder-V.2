# T-422 — Wave 4: Premium Desktop Shell & Diagnostics, ARBITER Doctor, One-Click Control Center DR Drill & Studio Readiness Scorecard

Статус: merged

## Зона файлов

- `tasks/T-422-wave4-premium-diagnostics-dr-desktop.md`
- `tasks/INDEX.md`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `orchestrator/src/ledger/diagnostics.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/test/diagnostics.test.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`
- `scripts/studio-readiness.ps1`
- `tests/df-readiness-checks.ps1`
- `tests/df-profile-regressions.ps1`

## Приёмка

- `Desktop Shell & Diagnostics` (`desktop/src/main.mjs` + `desktop/test/desktop.test.mjs`): `GET /api/health` и `cockpit:status` честно разделяют `edition` (`full-with-ui` | `shell-only`), `uiBundled` и живой статус ARBITER (`ready` vs `degraded`); добавлен защищённый Bearer-авторизацией `GET /api/diagnostics` без утечки хостовых путей; встроенный `Shell-Only` HTML рендерит доступный интерфейс без CDN и с `prefers-reduced-motion`.
- `ARBITER Doctor` (`orchestrator/src/ledger/diagnostics.mjs` + `orchestrator/src/cli.mjs` + `orchestrator/test/diagnostics.test.mjs`): строго read-only диагностика SQLite WAL (`PRAGMA quick_check`, `foreign_key_check`, `verifyChain`, истекшие `ISSUED` permits, активные запуски/lease) с кодом возврата `2` при `corrupt` и сохранением инварианта `P1-12` (не создаёт БД/каталоги на диске при отсутствии).
- `Control Center DR Drill` (`backup-handover.mjs` + `engineering-views.mjs` + `audit-wave4-regressions.test.mjs`): действие `backup_drill` в `app_backup_action`, кнопка `🧪 Учение DR` и KPI-лента DR Posture (`Последнее учение DR`, `RTO учения`, `RPO Target`) с честным состоянием до первого прогона и прохождением бюджета `AT-DS-11`.
- `Studio Readiness Scorecard` (`scripts/studio-readiness.ps1` + `tests/df-readiness-checks.ps1` + `tests/df-profile-regressions.ps1`): сводная оценка 6 контуров (`runtime`, `worktrees`, `knowledge`, `supplyChain`, `packaging`, `arbiter`) без утечки путей и с жёстким `overallStatus=blocked` при порче ARBITER ledger.
- Подтверждено локально в `.worktrees/T-422`: `desktop` (`npm test`), `orchestrator` (`npm test`), `control-center` (`ds:generate`, `ds:check`, `build`, `npm test`), `df-readiness-checks.ps1`, `df-profile-regressions.ps1`, `quality-gate.ps1`, `verify-task-scope.ps1 -TaskId T-422` и `task-worktree-audit.ps1 -Mode Audit`.
