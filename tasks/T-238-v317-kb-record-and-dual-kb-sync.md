# T-238 — Add V3.17 Layer A Record #27 to Dual-KB and Sync 27/10 Counts

Статус: done

## Зона файлов

- `tasks/T-238-v317-kb-record-and-dual-kb-sync.md`
- `tasks/INDEX.md`
- `knowledge/records/v317-layer-a-contracts-safeguards-and-governance.md`
- `knowledge/catalog.json`
- `README.md`
- `config/capability-map.json`
- `spec/СОСТОЯНИЕ.md`
- `docs/handoff.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- Создана принятая запись БЗ #27 `knowledge/records/v317-layer-a-contracts-safeguards-and-governance.md` с корректным SHA-256 в `knowledge/catalog.json` и успешным `scripts/kb.ps1 check`.
- Запись промоутирована через `df kb promote` и принята как #10 в общей БЗ `Knowledge_Base` (PR #46, eval-набор расширен до `57` запросов).
- Счётчики Dual-KB синхронизированы до `27/10` в `README.md`, `config/capability-map.json`, `spec/СОСТОЯНИЕ.md`, `docs/handoff.md`, `docs/studio-v3-guide.{ru,en}.md` и `tests/df-docs-and-gc-regressions.ps1`, обновлён `tasks/INDEX.md`.
- Проходят `df-docs-and-gc-regressions.ps1`, `df-cli-regressions.ps1`, `df doctor -Release` и аудит области/worktree.
