# T-198 — Release 1.0.0-v3.9 version bump and documentation sync

Статус: in_progress

## Зона файлов

- `tasks/T-198-release-1-0-0-v39.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- Версия CLI (`scripts/df.ps1`), MCP (`scripts/lib/DfMcp.psm1`), тестов (`tests/df-cli-regressions.ps1`), `README.md`, `docs/handoff.md`, `CHANGELOG.md` и `spec/СОСТОЯНИЕ.md` синхронизирована на `1.0.0-v3.9`.
- `CHANGELOG.md` содержит секцию `## 1.0.0-v3.9 — 2026-12-03` с описанием срезов `T-195`, `T-196`, `T-197`, `T-198`.
- `df doctor -Release`, `df gate -Quick`, целевые регрессии и `quality-gate` пройдены без ошибок.
