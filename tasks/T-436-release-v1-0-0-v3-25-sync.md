# T-436 — Release 1.0.0-v3.25: sync version parity, state, and changelog

Статус: merged

## Зона файлов

- `tasks/T-436-release-v1-0-0-v3-25-sync.md`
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

- Версия `1.0.0-v3.25` синхронизирована во всех 15 отслеживаемых файлах (CLI, MCP, Control Center, Desktop Installer, спецификации, `README.md`, `CHANGELOG.md`, `docs/handoff.md`, регрессионные тесты).
- В `CHANGELOG.md` добавлен раздел `## 1.0.0-v3.25 — 2026-12-19` (покрывает PR `#380`, `T-433` `#381`, `T-434` `#382`, `T-435` `#383`) с сохранением исторической записи `## 1.0.0-v3.24`.
- `spec/СОСТОЯНИЕ.md` обновлён до `1.0.0-v3.25` с сохранением `DRAFT / NOT READY` для `v2.0`.
- `df doctor -Release -Json` (`status: "pass"`), `tests/df-docs-and-gc-regressions.ps1` и `quality-gate.ps1` проходят.
