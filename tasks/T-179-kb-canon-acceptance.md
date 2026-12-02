# T-179 — Accept all 23 verified local KB records into canon

Статус: done

## Зона файлов

- `knowledge/catalog.json`
- `tasks/T-179-kb-canon-acceptance.md`

## Приёмка

- Все 23 записи в `knowledge/catalog.json` переведены из `draft` в `accepted` с `review` (`by: "owner"`, `at: "2026-12-02T08:00:00Z"`, `contentSha256` равным `contentSha256` записи и `evidence: ["owner-review:T-179", "kb-check:pass"]`).
- `pwsh -NoLogo -NoProfile -NonInteractive -File scripts/kb.ps1 check` проходит без ошибок.
- `df kb index` и `df kb recall -Query worktree -Json` на временном индексе вне worktree находят каноничные записи без `-IncludeDrafts`.
- Все 5 regression suites (`kb`, `kb2`, `df-mcp`, `df-cli`, `quality-gate`) завершаются с кодом `0`.
