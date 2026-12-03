# T-189 — Expand df-mcp to 12 tools with doctor_report and backup_verify

Статус: in_progress

## Зона файлов

- `tasks/T-189-mcp-doctor-and-backup-tools.md`
- `scripts/lib/DfMcp.psm1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- В `scripts/lib/DfMcp.psm1` сервер `df-mcp` расширен с 10 до 12 инструментов: добавлены `doctor_report` (`mode`: `standard|deep|release`) и `backup_verify` (`archivePath` с fail-closed проверкой пути и SHA-256).
- `tests/df-mcp-regressions.ps1` и `tests/df-cli-regressions.ps1` проверяют 12 инструментов, работу `doctor_report`, `backup_verify` и fail-closed отказы невалидных аргументов.
- Документация (`docs/studio-v3-guide.ru.md`, `docs/studio-v3-guide.en.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`) синхронизирована, все проверки зелёные.
