# T-534 — MCP Hygiene, Worktree Guard, Fleet MCP Auto-Installer & Architecture/KB Eval

Статус: done

## Цель

Закрыть оставшиеся паттерны из MIT-донора `cloudspannerecosystem/spannercg` (0 новых внешних зависимостей):
1. Гигиена MCP-демона (`ppid-watchdog`, `liveness-watchdog`, `attachProcessTeardown`, ленивый старт `tools/list`).
2. Общий `worktree-guard.mjs` + интеграция в `Spec Studio`, `KB2` и PowerShell `df-studio` MCP (`project_brief` / `kb_recall` с recoverable guidance при отсутствии индекса).
3. Универсальный идемпотентный авто-инсталлятор DF MCP для 8 IDE/CLI (чистый L1a `mcp-installer-plan.mjs`, безопасный IO `mcp-client-installer.mjs`, CLI `install-fleet-mcp.mjs`, опция `-RegisterFleetClients` и панель в `ИИ-Флот`).
4. Архитектурные гейты (`architecture-guards.test.mjs`) и eval-бенчмарк качества `kb_recall` (`kb-recall-eval.test.mjs`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `tasks/INDEX.md`
- `tasks/T-534-mcp-hygiene-worktree-installer.md`
- `scripts/install-control-center.ps1`
- `scripts/lib/DfMcpToolCall.ps1`
- `scripts/verify-layer-boundaries.mjs`
- `control-center/package.json`
- `control-center/scripts/install-fleet-mcp.mjs`
- `control-center/src/core/mcp-client-installer.mjs`
- `control-center/src/core/mcp-hygiene.mjs`
- `control-center/src/core/mcp-installer-plan.mjs`
- `control-center/src/core/spec-studio-engine.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/core/worktree-guard.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/mcp-installer-panel.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/kb-recall-eval.test.mjs`
- `control-center/test/mcp-hygiene-installer.test.mjs`

## Приёмка

- `mcp-installer-plan.mjs` зарегистрирован в `config/pure-l1a-manifest.json` и проходит `verify-layer-boundaries.mjs` (G-01).
- `PPID watchdog`, `liveness watchdog`, `attachProcessTeardown` и `lazyInit` покрыты тестами и подключены в `mcp-server.mjs`.
- `worktree-guard.mjs` изолирует `GIT_*`, отличает linked worktree от submodule и подключён в `spec-studio-engine.mjs`, `knowledge-base.mjs` и `DfMcpToolCall.ps1`.
- `df-mcp-regressions.ps1` проходит без регрессий; `KB_SHARED_UNAVAILABLE` сохраняет `isError: true`, отсутствие локального `.index/kb.sqlite` возвращает recoverable guidance без `isError: true`.
- Панель автоподключения DF MCP в `ИИ-Флот` проходит `ds:audit` `10.0/10 [PREMIUM] (blockers: 0)`.
- `architecture-guards.test.mjs`, `kb-recall-eval.test.mjs` и `mcp-hygiene-installer.test.mjs` и весь набор тестов `control-center` зелёные; все файлы `<= 1500` LOC.
