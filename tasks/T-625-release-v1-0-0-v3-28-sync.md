# T-625 — Release 1.0.0-v3.28 Version Parity, CHANGELOG.md, Plugin Sync & Desktop Build

Статус: done

## Зона файлов

- `CHANGELOG.md`
- `README.md`
- `config/capability-map.json`
- `control-center/capabilities.json`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/operator-desk-wave2.test.mjs`
- `docs/handoff.md`
- `docs/rules-coverage.md`
- `scripts/build-desktop-installer.ps1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tasks/INDEX.md`
- `tasks/T-625-release-v1-0-0-v3-28-sync.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-t495-governance-checks.ps1`

## TaskPacket

- **req_id:** Release-v3.28, VersionParity, CHANGELOG
- **mode:** solo
- **max_steps:** 20
- **max_retries:** 2
- **budget_usd:** 0.5
- **generator_model:** gemini-helium-high
- **evaluator_model:** none
- **skip_style:** true

## Приёмка

- Синхронизирована версия `1.0.0-v3.28` во всех активных CLI/MCP/Control Center/Desktop/документационных и тестовых файлах паритета (без правки исторического среза `## 1.0.0-v3.27` и `tasks/archive/rollup-T-001-T-589.md`).
- Секция `## Unreleased` в `CHANGELOG.md` оформлена в `## 1.0.0-v3.28 — 2027-01-02` со сводкой 154 коммитов (`T-444..T-624`, PR `#392..#575`).
- Пройдены `control-center` (`ds:generate`, `ds:check`, `ds:audit`, `build`, `test`) и `scripts/quality-gate.ps1`.
- Поставлен аннотированный git-тег `v1.0.0-v3.28`, синхронизирован плагин `df-control-center`, проверен `df doctor -Release -Json` и собран дистрибутив `DF-Studio-Desktop-1.0.0-v3.28`.
