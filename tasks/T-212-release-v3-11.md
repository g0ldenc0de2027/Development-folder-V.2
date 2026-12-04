# T-212 — Релизный срез Studio OS V3 `1.0.0-v3.11`

Статус: done

## Зона файлов

- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `README.md`
- `CHANGELOG.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `tasks/T-212-release-v3-11.md`

## Приёмка

- Версия CLI (`scripts/df.ps1`), MCP-сервера (`scripts/lib/DfMcp.psm1`), `README.md`, `CHANGELOG.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и тестов `tests/df-cli-regressions.ps1` синхронизирована на `1.0.0-v3.11`.
- В `CHANGELOG.md` добавлен раздел `## 1.0.0-v3.11 — 2026-12-04` с фиксацией `T-208`..`T-212` и обновления общей БЗ (Shared KB PR #41).
- `tests/df-cli-regressions.ps1`, `tests/df-mcp-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1`, `df gate -Quick` и `df doctor -Release` (`versionParity`, `changelogEntry`, `guidesParity`, `kbReleaseReady`) проходят со статусом `PASS`.
