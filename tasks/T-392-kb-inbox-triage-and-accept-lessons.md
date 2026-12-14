# T-392 — Accept 4 vetted KB inbox drafts and sync catalog counts

Статус: in_progress

## Зона файлов

- `tasks/T-392-kb-inbox-triage-and-accept-lessons.md`
- `README.md`
- `knowledge/catalog.json`
- `knowledge/records/audit-intake-calibration-rule.md`
- `knowledge/records/review-intake-verify-tracker.md`
- `knowledge/records/multi-project-kb-parallel-isolation.md`
- `knowledge/records/orchestrator-arbitrary-project-kb-routing.md`

## Приёмка

- 4 отобранных черновика из `data/knowledge/inbox/` приняты в канон (`df kb accept`): `audit-intake-calibration-rule`, `review-intake-verify-tracker`, `multi-project-kb-parallel-isolation`, `orchestrator-arbitrary-project-kb-routing`; в `README.md` добавлен снимок `31` принятой локальной записи с сохранением `T-313`.
- Пройдены `df kb index`, `df kb check` (`records: 31`, `integrity: pass`), `kb-regressions.ps1`, `kb2-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `quality-gate-regressions.ps1` и `verify-tracked-eol.ps1`.
