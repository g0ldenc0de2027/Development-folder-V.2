# T-221 — docs and release v3 13

Статус: done

## Зона файлов

- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `README.md`
- `CHANGELOG.md`
- `docs/handoff.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tasks/T-221-docs-and-release-v3-13.md`

## Приёмка

- Версия продукта, CLI и MCP-сервера синхронизирована с `1.0.0-v3.12` до `1.0.0-v3.13`.
- Обновлены двуязычные руководства Правила 16 (`docs/studio-v3-guide.ru.md` и `docs/studio-v3-guide.en.md` с сохранением 7 обязательных разделов), `CHANGELOG.md` (`1.0.0-v3.13`), `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и `spec/ТЗ.md` (с отражением ECDSA P-256 подписи, безопасного ingest Tier A/B, `df pr safeguards`, `74 × 10 = 740` i18n + `/studio-kb` и `20` MCP-инструментов).
- Все регрессии (`df-cli`, `df-mcp`, `df-docs-and-gc`, `project-viewer-ui`, `quality-gate-regressions`) и `df doctor -Release` (`12/12 PASS`) пройдены.
