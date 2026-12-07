# T-269 — Визуальный паспорт жизненного цикла проекта, графики Дни/Недели/Месяцы и стартовая смета/сроки в DF Control Center

Статус: done

## Цель

Добавить в раздел `Проекты и Сроки` единой панели `DF Control Center` (`control-center/`) наглядный паспорт сроков и стоимости от приёмки до сдачи (`project-lifecycle.mjs` + `app_save_project_plan`), визуальную дорожную карту этапов, двойную шкалу `Время vs Объём (SPI)`, переключение масштаба `По дням | По неделям | По месяцам | Всё время`, SVG-графики динамики и сгорания остатка (`Burndown`), кольцевые Donut-диаграммы структуры задач и бюджета, подробную таблицу хода разработки, управленческий вердикт и точное чтение полей `ProjectVelocity.psm1`.

## Зона файлов

- `CHANGELOG.md`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/project-lifecycle.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/analytics-views.mjs`
- `control-center/test/control-center.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-269-project-lifecycle-charts-estimator.md`

## Приёмка

- `npm --prefix control-center run build` и `npm --prefix control-center test` (`14 passed, 0 failed`) подтверждают расчёт начальных сроков и бюджета с 1-го дня, агрегацию `day`/`week`/`month`/`all`, сохранение плана в `ControlConfigStore` (`app_save_project_plan`) и корректный рендеринг SVG-графиков, Donut и Burndown без XSS.
- `tests/df-docs-and-gc-regressions.ps1`, `tests/quality-gate-regressions.ps1`, `scripts/verify-task-scope.ps1 -TaskId T-269 -BaseRef origin/main`, `df task audit -Json`, `df doctor -Release -Json` и полный `scripts/quality-gate.ps1` пройдены с `QUALITY-GATE=PASS`.
