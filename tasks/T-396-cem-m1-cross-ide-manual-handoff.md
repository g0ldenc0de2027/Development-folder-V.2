# T-396 — Implement Cross-IDE Manual Handoff M1 in DF Control Center (CEM-001/003/007/008)

Статус: in_progress

## Зона файлов

- `spec/СОСТОЯНИЕ.md`
- `spec/cross-ide-memory.md`
- `docs/roadmap.md`
- `control-center/package.json`
- `control-center/src/core/cross-ide-handoff.mjs`
- `control-center/src/core/cross-ide-worktree-reader.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/cross-ide-handoff.test.mjs`
- `tasks/T-396-cem-m1-cross-ide-manual-handoff.md`

## Приёмка

- Зафиксирован допуск `READY (M1)` в `spec/СОСТОЯНИЕ.md`, `spec/cross-ide-memory.md` и `docs/roadmap.md` (волны `M2`–`M3` остаются `DRAFT / NOT READY`, 6-парный человеческий пилот остаётся `[ ]`).
- Реализовано чистое in-memory ядро `control-center/src/core/cross-ide-handoff.mjs` (`CEM-001`/`CEM-003`/`CEM-007`/`CEM-008`, без `node:*`, сети, записи на диск, `localStorage`, буфера обмена и новых MCP-инструментов) и read-only `cross-ide-worktree-reader.mjs`.
- В `DF Control Center` (`backup-handover`) подключена opt-in панель (выключена по умолчанию).
- `control-center`: `npm run build && npm test` (вкл. `cross-ide-handoff.test.mjs`), `tests/desktop-installer-checks.ps1`, `tests/df-docs-and-gc-regressions.ps1`, `tests/quality-gate-regressions.ps1`, `scripts/verify-tracked-eol.ps1` и `scripts/verify-task-scope.ps1` (`10/10`) — PASS.
