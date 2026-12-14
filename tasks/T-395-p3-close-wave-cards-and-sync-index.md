# T-395 — Close 11 merged Wave 0-3 task cards and refresh tasks/INDEX.md

Статус: in_progress

## Зона файлов

- `tasks/T-384-p0-security-hardening.md`
- `tasks/T-385-p1-mcp-handover-security.md`
- `tasks/T-386-p1-control-center-hardening.md`
- `tasks/T-387-p1-arbiter-ledger-hardening.md`
- `tasks/T-388-p2-core-signing-deps-kb-hardening.md`
- `tasks/T-389-p2-cc-arbiter-reliability-ux.md`
- `tasks/T-390-p2-gate-config-docs-parity.md`
- `tasks/T-391-p2-close-merged-cards-and-sync-index.md`
- `tasks/T-392-kb-inbox-triage-and-accept-lessons.md`
- `tasks/T-393-p3-gc-cache-spec-escape-e2e-timeout.md`
- `tasks/T-394-p3-modularize-cc-adapters.md`
- `tasks/INDEX.md`
- `tasks/T-395-p3-close-wave-cards-and-sync-index.md`

## Приёмка

- Карточки 11 влитых PR Волн 0–3 (`T-384`..`T-394`) переведены из `in_progress` в `merged`.
- `tasks/INDEX.md` пересобран через `df task index -Write` (UTF-8 no-BOM, LF).
- `df task audit -Json` возвращает `staleCount: 0`, `tests/df-docs-and-gc-regressions.ps1`, `tests/quality-gate-regressions.ps1`, `scripts/verify-tracked-eol.ps1` и `scripts/verify-task-scope.ps1` (`13/13`) — PASS.
