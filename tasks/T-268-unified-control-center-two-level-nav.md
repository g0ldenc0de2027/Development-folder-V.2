# T-268 — Единый DF Control Center с двухуровневым меню, встроенной аналитикой проекта и эволюцией Эталона

Статус: done

## Цель

Объединить функциональность `Project Viewer` (сроки, прогноз завершения `PERT`, готовность объёма, смету `₽ / $` с курсом ЦБ РФ, `Worklog & Velocity`, калибратор планирования и реестр задач) и `Эволюцию Эталона` (`df template`) внутрь единой панели `DF Control Center` (`control-center/`) с двухуровневой навигацией: главное верхнее горизонтальное меню (`5` групп) и контекстное левое вертикальное меню подразделов (`15` представлений).

## Зона файлов

- `CHANGELOG.md`
- `control-center/README.md`
- `control-center/capabilities.json`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/project-viewer-bridge.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/template-evolution.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/analytics-views.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/test/control-center.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-268-unified-control-center-two-level-nav.md`

## Приёмка

- `npm --prefix control-center run build` и `npm --prefix control-center test` (`13 passed, 0 failed`) подтверждают 5 верхних горизонтальных групп, 15 зарегистрированных представлений, XSS-экранирование новых экранов и подтверждение на мутациях (`app_template_action`).
- `tests/df-docs-and-gc-regressions.ps1`, `tests/quality-gate-regressions.ps1`, `scripts/verify-task-scope.ps1 -TaskId T-268 -BaseRef origin/main`, `df task audit -Json`, `df doctor -Release -Json` и полный `scripts/quality-gate.ps1` пройдены с `QUALITY-GATE=PASS`.
