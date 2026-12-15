# T-401 — Harden To-Do undo/SQLite concurrency, UI state/a11y, and Windows Quick-Capture overlay

Статус: in_progress

## Зона файлов

- `tasks/T-401-harden-todo-planner-and-overlay.md`
- `tasks/T-400-fix-modal-click-propagation.md`
- `tasks/INDEX.md`
- `control-center/scripts/win-quick-capture.ps1`
- `control-center/src/core/todo-nlp.mjs`
- `control-center/src/core/todo-store.mjs`
- `control-center/src/modules/todo-planner.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/todo-view.mjs`
- `control-center/test/todo-planner.test.mjs`

## Приёмка

- Исправлены все P0 находки To-Do & Windows Overlay аудита:
  - SQLite `undo()` использует `ON CONFLICT DO UPDATE` вместо `INSERT OR REPLACE`, сохраняя `todo_steps` и `todo_focus_sessions`; все мутации и первичная инициализация схемы/сидов выполняются атомарно внутри `BEGIN IMMEDIATE`, `PRAGMA synchronous = NORMAL` ставится на каждом подключении, `bulkAction` чанкует `IN (...)`.
  - В `todo-view.mjs` и `app.mjs` кнопка `Сохранить` скрывается в режиме Markdown-превью и не стирает заметку; дедуплицированы одновременные сохранения; добавлена последовательная защита `todoCallSeq` и синхронизация фильтров для `Ctrl+K` / DnD / bulk.
  - Исправлен regex времени в `win-quick-capture.ps1` (`Get-TodoNlpChips`), асинхронный неблокирующий fetch списков, мультимониторное позиционирование с DPI-масштабом, отмена таймера скрытия, `Ctrl+Enter` в заметках, и handshake запуска/остановки между `todo-planner.mjs` и `win-quick-capture.ps1`.
- Исправлены WCAG-контрасты светлой темы, sticky-панель деталей, иерархический `Escape` и RU-раскладка (`ev.code`), NLP (`29.02` и предлоги `во`/`до`/`на`), защита inline-кода в `renderSafeTodoMarkdown`.
- `npm run build` (`< 2 MiB`, без `onclick=`), `npm test` и PS1 AST/`-DryRun` проверки проходят без ошибок.
