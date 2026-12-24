# T-539 — Commercial Ideas Funnel (To-Do ↔ Radar Scout Pro Hybrid Bridge)

Статус: done

## Цель

Собрать сквозную воронку коммерческих идей в DF Control Center без раздувания `todo-store.mjs` (`1496/1500` LOC) и без новых top-level MCP-модулей (сохраняем `19` модулей):
1. Отдельное SQLite WAL-хранилище `commercial-ideas-store.mjs` (подключён `createWalValve`, Guard 1) и чистый L1a-движок оценки `commercial-ideas-logic.mjs` (`GO / WATCH / NO_GO`, честный потолок `WATCH` при отсутствии доказательств, настраиваемые пороги, дефолт `ru_intl`, `buildProjectHandoffFromIdea`).
2. Гибридный мост `radar-scout-bridge.mjs` к соседнему проекту `Radar Scout Pro` (`4. OSINT and DEEP RESEARCH PARSER`): сначала пробует живой loopback `127.0.0.1:4799/api/health`, при выключенном окне автоматически откатывается на headless CLI `src/cli.mjs` (`opportunity` / `search` / `watchlist add`), а при отсутствии Radar честно возвращает recoverable `RADAR_SCOUT_UNAVAILABLE`.
3. Второй инструмент `app_commercial_idea_action` внутри `todo-planner.mjs` (100% классификация Default-Deny в `tool-auth-policy.mjs`) с переходом из `GO` в **«Создать проект + Spec Studio»**, из `WATCH` в **Watchlist Radar** и из `NO_GO` в **Архив** с причиной отказа.
4. Компактная панель `commercial-ideas-panel.mjs` прямо внутри *Планировщик и Идеи* (`smartList === 'commercial_ideas'`, работает в обоих режимах + `Ctrl+K`), оценка `ds:audit` = `10.0/10 [PREMIUM] (0 blockers)`.

## Зона файлов

- `config/pure-l1a-manifest.json`
- `tasks/INDEX.md`
- `tasks/T-539-commercial-ideas-radar-bridge.md`
- `control-center/package.json`
- `control-center/src/core/commercial-ideas-logic.mjs`
- `control-center/src/core/commercial-ideas-store.mjs`
- `control-center/src/core/radar-scout-bridge.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/todo-planner.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/commercial-ideas-panel.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/todo-view.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/commercial-ideas-radar.test.mjs`

## Приёмка

- `commercial-ideas-logic.mjs` зарегистрирован в `config/pure-l1a-manifest.json` и проходит G-01.
- `commercial-ideas-store.mjs` зарегистрирован в Guard 1 и использует `createWalValve`.
- Гибридный мост `radar-scout-bridge.mjs` проверен на `live_api`, `headless_cli` fallback, recoverable `RADAR_SCOUT_UNAVAILABLE` и symlink rejection.
- `app_commercial_idea_action` полностью классифицирован в Default-Deny и поддерживает всю воронку `create_idea → evaluate_idea → GO/WATCH/NO_GO → Create Project / Watchlist / Archive`.
- `commercial-ideas-panel.mjs` проходит `ds:audit = 10.0/10 [PREMIUM] (0 blockers)`, `AT-DS-11` и `NO-SHELFWARE=PASS`.
