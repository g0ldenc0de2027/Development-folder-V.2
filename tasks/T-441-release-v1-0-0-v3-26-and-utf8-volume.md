# T-441 — Release 1.0.0-v3.26, UTF-8 volumeLabel fix, and ADR-01/M1 pilot runbook

Статус: merged

## Зона файлов

- `tasks/T-441-release-v1-0-0-v3-26-and-utf8-volume.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `README.md`
- `config/capability-map.json`
- `control-center/capabilities.json`
- `control-center/src/core/shared-kb-vault.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/operator-desk-wave2.test.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `docs/adr01-m1-pilot-runbook.md`
- `docs/handoff.md`
- `scripts/build-desktop-installer.ps1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- `control-center/src/core/shared-kb-vault.mjs`: принудительный UTF-8 stdout (`[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`) и явный путь `pwsh.exe` в `getWindowsVolumeIdentity` и `pickFolderNativeWindows` устраняют искажение кириллицы OEM CP866 в `volumeLabel`; проверка в `shared-kb-vault.test.mjs`.
- `docs/adr01-m1-pilot-runbook.md`: честный протокол живого пилота `ADR-01` (`CALIBRATING`, `n=0/30`) и `Cross-IDE M1` (`0/6` парных переключений) без синтетических заглушек.
- Версия `1.0.0-v3.26` синхронизирована во всех 15 отслеживаемых файлах, `CHANGELOG.md` (с сохранением `## 1.0.0-v3.25`) и `spec/СОСТОЯНИЕ.md` (с сохранением `DRAFT / NOT READY` для `v2.0`).
- `df doctor -Release -Json` (`pass`), `verify-v2-readiness.ps1 -Json` (`pass`), `control-center` tests, `df-docs-and-gc-regressions.ps1` и `quality-gate.ps1` проходят.
