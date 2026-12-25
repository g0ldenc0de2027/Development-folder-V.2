# T-552 — Wave 3: Desktop Read-Only Parity (`app_read_artifact`, Improvement Journal & Commercial Ideas)

- **Статус**: `done`
- **Ветка**: `task/T-552-desktop-readonly-parity`
- **Цель**: Расширить read-only Desktop host (`desktop/src/main.mjs`, `<= 1500 LOC`) безопасным доступом к логам (`app_read_artifact`), Журналу улучшений (`improvement-journal.sqlite`) и Коммерческим идеям (`commercial-ideas.sqlite`) с диагностикой в `/api/diagnostics`, строгими `403` на все мутации и проверкой сборки `build-desktop-installer.ps1 -RequireUiBundle`.

## Зона файлов

- `tasks/T-552-desktop-readonly-parity.md`
- `tasks/INDEX.md`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`

## Критерии приёмки

- [x] `DESKTOP_ALLOWED_UI_TOOLS` включает `app_read_artifact`, `app_improvement_journal_action`, `app_commercial_idea_action`; `DESKTOP_SUPPORTED_MINIMAL_TABS` остаётся `['today', 'projects']` (паритетный тест `dual-mode-ui.test.mjs` зелёный).
- [x] `readDesktopJournalFromDisk` и `readDesktopCommercialIdeasFromDisk` работают строго `readOnly: true`, через `validateSafeLocalFile` (защита от symlink/UNC/cloud), с безопасным `JSON.parse` и без падения при отсутствующих БД/таблицах.
- [x] `buildDesktopDashboard` и `/api/diagnostics` честно показывают `improvement-journal` и `commercialIdeas` (доступность, счётчики, `readOnly: true`).
- [x] `POST /api/ui/tool` поддерживает `app_read_artifact` (`job-log`/`ticket-log`, `title`, `403` на прочие `kind`, `404` на traversal/missing), `app_improvement_journal_action` (`list`/`stats`/`get`, `403` на мутации), `app_commercial_idea_action` (`list`/`stats`/`get` → `{item, handoff}`, `403` на мутации).
- [x] Тесты `desktop` (18/18), `control-center`, `verify-architecture-budget`, `build-desktop-installer.ps1 -RequireUiBundle`, кросс-ревью `WorkBuddy hy4.1-flash`, `quality-gate.ps1` и Hosted CI зелёные.
