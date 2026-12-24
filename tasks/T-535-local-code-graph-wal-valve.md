# T-535 — Local DF Code Graph (SQLite + WAL Valve + df_code_explore)

Статус: done

## Цель

Реализовать локальный **DF Code Graph** и **SQLite WAL Checkpoint Valve** по MIT-схеме `cloudspannerecosystem/spannercg` (**0 новых внешних зависимостей**, встроенный `node:sqlite`):
1. `sqlite-wal-valve.mjs`: отключение хаотичного `wal_autocheckpoint`, `PASSIVE` checkpoint при достижении `softCapBytes` (16 МБ) и `TRUNCATE` + backpressure при `hardCapBytes` (32 МБ); подключён в `TodoStore` и `code-graph-store.mjs`.
2. `code-graph-parser.mjs` (чистый L1a): лексический стриппер комментариев/строк с сохранением смещений и номеров строк, извлечение символов/импортов/вызовов/динамических границ для JS/TS/Py/PS1/Go/Rust/SQL и нумерованные сниппеты `L<n>: ...`.
3. `code-graph-store.mjs`: SQLite-схема (`files`, `nodes`, `edges`, `unresolved_refs`, `graph_meta`), инкрементальный пересчёт по SHA-256, автоматическое доразрешение `unresolved_refs`, BFS Blast Radius и проверка `worktree-guard`.
4. Единый инструмент `df_code_explore` (`visibility: ['model', 'app']`) с recoverable guidance `CODE_GRAPH_NOT_INDEXED` и компактной панелью в Spec Studio.

## Зона файлов

- `config/pure-l1a-manifest.json`
- `tasks/INDEX.md`
- `tasks/T-535-local-code-graph-wal-valve.md`
- `control-center/package.json`
- `control-center/src/core/code-graph-parser.mjs`
- `control-center/src/core/code-graph-store.mjs`
- `control-center/src/core/sqlite-wal-valve.mjs`
- `control-center/src/core/todo-store.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/ui/views/code-graph-panel.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/spec-studio-view.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/code-graph.test.mjs`

## Приёмка

- `code-graph-parser.mjs` зарегистрирован в `config/pure-l1a-manifest.json` и проходит `verify-layer-boundaries.mjs` (G-01).
- `sqlite-wal-valve.mjs` подключён в `todo-store.mjs` (LOC `<= 1500`) и `code-graph-store.mjs`, проверены `PASSIVE` и `TRUNCATE` + backpressure.
- `code-graph-store.mjs` инкрементально индексирует по SHA-256, доразрешает `unresolved_refs`, возвращает Blast Radius и recoverable guidance без `isError: true`.
- `df_code_explore` зарегистрирован с Default-Deny политикой и `visibility: ['model', 'app']`.
- `ds:audit` = `10.0/10 [PREMIUM] (blockers: 0)`, все тесты (`code-graph.test.mjs` и общий набор `control-center`) зелёные.
