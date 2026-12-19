# T-443 — Release 1.0.0-v3.27: sync version parity, state, and changelog

Статус: merged

## Зона файлов

- `tasks/T-443-release-v1-0-0-v3-27-sync.md`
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

- Версия `1.0.0-v3.27` синхронизирована во всех 15 отслеживаемых файлах, `CHANGELOG.md` (с сохранением `## 1.0.0-v3.26`) и `spec/СОСТОЯНИЕ.md` (с сохранением `DRAFT / NOT READY` для `v2.0`).
- `df doctor -Release -Json` (`pass`), `verify-v2-readiness.ps1 -Json` (`pass`), `df task audit` (`0/0`) и `quality-gate.ps1` проходят.
