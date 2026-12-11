# T-313 — Sync Shared KB canonical record count to 17 across docs and tests

Статус: done

## Зона файлов

- `README.md`
- `docs/roadmap.md`
- `docs/studio-v3-guide.ru.md`
- `knowledge/README.md`
- `tasks/T-313-sync-shared-kb-17-records.md`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- Синхронизирован актуальный счётчик канонических записей общей БЗ (`17` после принятия реестров OSINT/Deep Research доноров, архитектуры БЗ и 12-линзового Zero-Loss протокола диссекции) в `README.md`, `docs/roadmap.md`, `docs/studio-v3-guide.ru.md`, `knowledge/README.md` и `tests/df-docs-and-gc-regressions.ps1` (`Dual-KB 27/17`).
- Проверены `scripts/kb.ps1 check` (`integrity: pass`, `records: 27`), `scripts/kb.ps1 doctor` (`sharedStatus: current`, `sharedSchemaVersion: 2`, `policyDrift: false`), `tests/df-docs-and-gc-regressions.ps1` и hosted CI `quality-gate`.
