# T-217 — Актуализация двуязычных справок и релизный срез Studio OS V3 `1.0.0-v3.12`

Статус: done

## Зона файлов

- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `README.md`
- `CHANGELOG.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `tasks/T-217-docs-and-release-v3-12.md`

## Приёмка

- Оба руководства Правила 16 (`docs/studio-v3-guide.ru.md`, `docs/studio-v3-guide.en.md`) обновлены с сохранением разделов `## 1`..`## 7`, всех 15 команд CLI `df`, 9 профилей (`py-data`, `db-stack`), 18 MCP-инструментов (`deps_sbom`, `kb_promote_preview`), встроенного CycloneDX 1.5 SBOM в `df handover`, `df task sync`/`baseSync`, федеративного `df kb doctor`, общей БЗ с `kb_inbox.py` и панели просмотрщика `GET /studio` (`44 × 10 = 440` строк i18n).
- Версия синхронизирована на `1.0.0-v3.12` в `scripts/df.ps1`, `scripts/lib/DfMcp.psm1`, `README.md`, `CHANGELOG.md` (`## 1.0.0-v3.12 — 2026-12-04`), `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и `tests/df-cli-regressions.ps1`.
- Регрессии `df-cli`, `df-mcp`, `df-docs-and-gc`, `project-viewer-ui`, `df gate -Quick` и все 12 проверок `df doctor -Release` проходят без ошибок.
