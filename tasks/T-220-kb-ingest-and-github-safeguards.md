# T-220 — kb ingest and github safeguards

Статус: done

## Зона файлов

- `scripts/lib/KbIngest.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `docs/roadmap.md`
- `tests/df-ingest-checks.ps1`
- `tests/kb2-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-220-kb-ingest-and-github-safeguards.md`

## Приёмка

- Реализован модуль `scripts/lib/KbIngest.psm1`: безопасный офлайн multi-format KB ingest (`Tier A` текст/код/конфиги/HTML-strip, `Tier B` `.docx` OOXML с защитой от zip-bomb и XXE `DtdProcessing=Prohibit` и `.pdf` с отказом на `/JavaScript|/JS|/OpenAction|/AA|/Launch`, fail-closed `KB_INGEST_UNSUPPORTED_FORMAT` для `Tier C/D`), `Assert-KbNoSecret` и запись KB2 draft без утечек путей хоста.
- Добавлены CLI-подкоманды `df kb capabilities`, `df kb ingest` и `df pr safeguards`, а также MCP-инструмент #20 `kb_ingest_capabilities`.
- Обновлён `docs/roadmap.md` (закрыта проверка email safeguards и актуализирован Этап 5 с сохранением исторических инвариантов T-003).
- Все профильные регрессии (`kb2`, `df-ingest-checks`, `df-mcp`, `df-cli`, `project-viewer`, `quality-gate-regressions`) и `df gate -Quick` пройдены без ошибок.
