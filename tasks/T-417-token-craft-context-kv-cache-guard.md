# T-417 — Integrate Hardened Token Craft 3-Level Context & KV-Cache Guard (from stash@{0})

Статус: merged

## Зона файлов

- `tasks/T-417-token-craft-context-kv-cache-guard.md`
- `tasks/INDEX.md`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- Из `stash@{0}` перенесена политика трёхуровневого Context & KV-Cache Guard (`off`, `banner`, `hard_stop`, `auto_handoff`), MCP-инструмент `app_token_craft_guard_config` и UI-панель `#token-craft-guard-panel` в `renderTokenCraftSummaryPanel` с полной совместимостью с инвариантами `R-027` и `R-028`.
- Устранены все 3 дефекта безопасности исходного стэша: удалён параметр `configPath` из схемы `app_token_craft_guard_config` (`additionalProperties: false`, инъекция пути разрешена только через доверенный конструктор/контекст); удалены возврат сырых путей (`configPath`/`path`) и fallback-запись в `os.tmpdir()`, добавлены проверка symlink/reparse через `lstatSync` и атомарная запись (`wx` + `fsyncSync` + `renameSync`); `app_token_craft_guard_config` (`action=update`) включён в `isMutatingInvocation` с обязательной проверкой `_appToken`, а `action=get` добавлен в `READ_ONLY_SUBACTIONS`.
- Подтверждено локально и в CI: `control-center` `npm run ds:check`, `npm run build`, `npm test` (включая `R-027`, `R-028`, `T-416` и регрессионный тест `T-417`), `verify-task-scope.ps1` и `quality-gate.ps1` проходят со статусом PASS.
