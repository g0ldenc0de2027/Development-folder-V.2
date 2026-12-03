# T-194 — Release 1.0.0-v3.8 version bump and documentation sync

Статус: in_progress

## Зона файлов

- `tasks/T-194-release-1-0-0-v38.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- Версия CLI (`scripts/df.ps1`), MCP (`scripts/lib/DfMcp.psm1`), тестов (`tests/df-cli-regressions.ps1`), `README.md`, `docs/handoff.md`, `CHANGELOG.md` и `spec/СОСТОЯНИЕ.md` синхронизирована на `1.0.0-v3.8`.
- `CHANGELOG.md` содержит секцию `## 1.0.0-v3.8 — 2026-12-03` с описанием срезов `T-191`, `T-192`, `T-193`, `T-194`.
- `df doctor -Release`, `df gate -Quick`, целевые регрессии и `quality-gate` пройдены без ошибок.
