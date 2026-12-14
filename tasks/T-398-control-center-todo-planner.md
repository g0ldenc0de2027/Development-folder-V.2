# T-398 — Add premium Microsoft To Do planner module and SQLite FTS5 engine to DF Control Center

Статус: in_progress

## Зона файлов

- `tasks/T-398-control-center-todo-planner.md`
- `control-center/capabilities.json`
- `control-center/package.json`
- `control-center/scripts/todo-cli.mjs`
- `control-center/scripts/win-quick-capture.ps1`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/todo-nlp.mjs`
- `control-center/src/core/todo-store.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/todo-planner.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/todo-view.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/test/cross-ide-handoff.test.mjs`
- `control-center/test/todo-planner.test.mjs`

## Приёмка

- Вкладка `todo-planner` («Планировщик и Идеи») интегрирована в `DF Control Center` (группа `projects`, `order: 11`), паритет `capabilities.json` (16 модулей) и `INITIAL_TABS` (14 модулей в реестре) соблюдён.
- Локальное хранилище на базе `node:sqlite` (`WAL` + `FTS5`) поддерживает списки, задачи, шаги, заметки, теги, приоритеты P1–P4, Мой день с предложениями, повторения, Pomodoro-сессии, Undo-стек, JSON/Markdown экспорт и передачу идеи в `df kb capture` (с обязательным `confirmAction: true`) и шаблон карточки `T-XXX`.
- Чистый RU/EN NLP парсер `todo-nlp.mjs` работает в Node и в браузерном esbuild-бандле без `node:*` зависимостей.
- Записи `app_todo_action` защищены `_appToken`, весь пользовательский вывод экранирован через `esc()`.
- `npm run build` (`< 2 MiB`, CSP-clean), `npm test` (все 3 набора тестов) и все PS1-гейты проходят без ошибок.
