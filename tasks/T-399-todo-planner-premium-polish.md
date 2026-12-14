# T-399 — Harden To-Do planner audit P0/P1 findings and deliver premium DnD, bulk ops, Markdown, Ctrl+K, and live overlay NLP

Статус: in_progress

## Зона файлов

- `tasks/T-399-todo-planner-premium-polish.md`
- `tasks/T-397-close-t396-and-integrate-legacy-fixes.md`
- `tasks/T-398-control-center-todo-planner.md`
- `tasks/INDEX.md`
- `control-center/README.md`
- `control-center/scripts/todo-cli.mjs`
- `control-center/scripts/win-quick-capture.ps1`
- `control-center/src/core/todo-nlp.mjs`
- `control-center/src/core/todo-store.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/todo-planner.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/todo-view.mjs`
- `control-center/test/todo-planner.test.mjs`

## Приёмка

- Исправлены все P0/P1 замечания аудита `T-398`: разведены `filter*` и поля мутации в `app_todo_action`; устранена инъекция и ASCII-порча `.cmd` в Windows Startup (заменено на Unicode `.lnk` через `WScript.Shell`); заменено слепое `process.kill(prev.pid)` на именованный `EventWaitHandle` + проверку `Win32_Process`; исправлены SQLite `busy_timeout`/`BEGIN IMMEDIATE`, кэш-оптимизация `PRAGMA user_version` + `WHERE task_id IN (...)`, `focusStats` по локальному времени и `pomodoro`/`deep_work`, `my_day` подсчёт, перенос повторов через статус, кириллический инфиксный поиск и парсер `todo-nlp.mjs`.
- Добавлены премиум-функции: безопасный Markdown-превью заметок (`renderSafeTodoMarkdown`), HTML5 Drag-and-Drop (Канбан-колонки + списки сайдбара) и `sortOrder`, массовые операции (`bulkAction`) с атомарным Undo, экспорт/импорт JSON с `confirmAction: true` и откатом, сортировка + метрики продуктивности и стрик, быстрый захват/поиск в `Ctrl+K`, переименование списков, а также live-чипы NLP, заметки и переключатель автозапуска в `win-quick-capture.ps1`.
- Актуализированы `control-center/README.md` (`16 views`) и карточки `T-397`/`T-398` + `tasks/INDEX.md`.
- `npm run build` (`< 2 MiB`, CSP-clean), `npm test` (все 3 набора) и все PS1-гейты проходят без ошибок.
