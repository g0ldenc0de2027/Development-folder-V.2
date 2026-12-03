# T-207: Релиз Studio OS V3 `1.0.0-v3.10` и усиление `guidesParity`

Задача: T-207
Статус: done
Ветка: task/T-207-release-v3-10
Владелец: owner
Исполнитель: Antigravity

## Цель
Поднять версию Studio OS V3 до `1.0.0-v3.10` во всех точках контроля (`scripts/df.ps1`, `scripts/lib/DfMcp.psm1`, `README.md`, `CHANGELOG.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`, `tests/df-cli-regressions.ps1`), а также усилить проверку `guidesParity` в `df doctor -Release` проверкой наличия всех 7 разделов Правила 16 (`## 1.`..`## 7.`) в обоих руководствах (`RU` и `EN`).

## Зона файлов
- `tasks/T-207-release-v3-10.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `README.md`
- `CHANGELOG.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка
- `df version -Json`, `df mcp smoke -Json`, `README.md`, `CHANGELOG.md`, `docs/handoff.md` и `spec/СОСТОЯНИЕ.md` синхронизированы на `1.0.0-v3.10`.
- `df doctor -Release` (`checks.guidesParity`) проверяет как все 15 команд `df`, так и все 7 нумерованных разделов Правила 16 (`## 1.`..`## 7.`) для RU и EN руководств, возвращая `missingSectionsRu` и `missingSectionsEn`.
- `tests/df-cli-regressions.ps1`, `tests/df-mcp-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1`, `df gate -Quick` и `df doctor -Release` проходят без ошибок.
