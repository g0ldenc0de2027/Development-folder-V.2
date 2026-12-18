# T-432 — Release 1.0.0-v3.24: sync version parity, docs, state, and changelog

Статус: merged

## Зона файлов

- `tasks/T-432-release-v1-0-0-v3-24-sync.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `README.md`
- `config/capability-map.json`
- `control-center/capabilities.json`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/operator-desk-wave2.test.mjs`
- `docs/handoff.md`
- `scripts/build-desktop-installer.ps1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- Версия `1.0.0-v3.24` синхронизирована во всех 15 отслеживаемых файлах (CLI, MCP, Control Center, Desktop Installer, спецификации, `README.md`, `CHANGELOG.md`, `docs/handoff.md`, регрессионные тесты).
- В `CHANGELOG.md` добавлен раздел `## 1.0.0-v3.24 — 2026-12-19` с сохранением исторической записи `## 1.0.0-v3.23`.
- В `spec/СОСТОЯНИЕ.md` отражены Волны 7–8 (`T-425`, `T-431`), фиксы инсталлятора (`T-426..T-429`), ускорение CI / закрытие `T-314` / `verify-v2-readiness.ps1` (`T-430`) и сохранена честная граница `DRAFT / NOT READY` для `v2.0`.
- Подтверждено `df doctor -Release`, `tests/df-docs-and-gc-regressions.ps1`, `verify-architecture-budget.ps1`, `verify-studio-registry.ps1`, `control-center` `npm test` и `quality-gate.ps1`.
