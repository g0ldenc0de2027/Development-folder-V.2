# T-185 — Premium Release Readiness (df doctor -Release, CHANGELOG, README, Handoff)

Статус: in_progress

## Зона файлов

- `tasks/T-185-premium-release-readiness-v36.md`
- `scripts/df.ps1`
- `tests/df-cli-regressions.ps1`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`

## Приёмка

- `scripts/df.ps1 doctor -Release` запускает все 7 проверок `-Deep` и 4 релизных fail-closed проверки (`versionParity`, `changelogEntry`, `guidesParity`, `kbReleaseReady`).
- `CHANGELOG.md`, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и двуязычные руководства синхронизированы под `1.0.0-v3.6` с соблюдением инвариантов `quality-gate-regressions.ps1` и `df-docs-and-gc-regressions.ps1`.
- Позитивный и негативный fail-closed тесты `df doctor -Release` добавлены в `tests/df-cli-regressions.ps1`, все файлы строго LF UTF-8 без BOM, локальные и CI-проверки зелёные.
