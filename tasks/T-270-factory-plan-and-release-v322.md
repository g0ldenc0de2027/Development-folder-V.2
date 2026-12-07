# T-270 — Связка df new с планом сроков/цены, авто-открытие проектов и релиз 1.0.0-v3.22

Статус: done

## Цель

Связать фабрику проектов `df new` и панель `DF Control Center` (`T-268`, `T-269`) с единым стартовым планом сроков/цены (`plan/project-plan.json`), обеспечить автоматическое обнаружение проектов в `Projects/` внутри «Проекты и Сроки» без ручного редактирования реестра, дошлифовать живой UI и выпустить подписанный релиз `1.0.0-v3.22`.

## Зона файлов

- `CHANGELOG.md`
- `README.md`
- `config/capability-map.json`
- `control-center/README.md`
- `control-center/capabilities.json`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/modules/projects-factory.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/analytics-views.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/test/control-center.test.mjs`
- `docs/handoff.md`
- `docs/rules-coverage.md`
- `docs/studio-v3-guide.en.md`
- `docs/studio-v3-guide.ru.md`
- `knowledge/catalog.json`
- `knowledge/records/project-map.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tasks/INDEX.md`
- `tasks/T-270-factory-plan-and-release-v322.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-factory-regressions.ps1`

## Приёмка

- `New-DfProject` (`df new`) генерирует стартовый паспорт сроков и бюджета `plan/project-plan.json` и секцию `Initial Schedule & Budget Baseline` в `spec/delivery-brief.md` с поддержкой переопределения параметров (`-StartDate`, `-PlannedTasks`, `-PlannedHours`, `-HoursPerDay`, `-WorkDaysPerWeek`, `-RateRub`, `-PlannedAiUsd`, `-RiskBufferPct`) и fail-closed проверкой.
- `DF Control Center` автоматически подхватывает проекты из `Projects/` (`origin: workspace_auto`), читает и синхронно обновляет `plan/project-plan.json` через `app_save_project_plan`, корректно считает Donut задач без двойного учёта блокеров и показывает офлайн-калибратор даже до первой синхронизации Git/Viewer.
- Версия `1.0.0-v3.22` синхронизирована в CLI, MCP, Control Center, документах, спецификациях, RU/EN руководствах, БЗ (`knowledge/records/project-map.md`, `knowledge/catalog.json`), тестах, `df doctor -Release` и `quality-gate.ps1`.
- Выпущен подписанный GitHub Release `v1.0.0-v3.22` с архивом `.zip`, `.sha256.json`, `.sig.json` и `studio-release.pub.pem`.
