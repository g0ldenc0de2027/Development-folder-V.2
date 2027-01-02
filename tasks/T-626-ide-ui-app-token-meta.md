# T-626 — Inject `df-app-token` Meta Tag in MCP App `ui://` HTML Resources

Статус: done

## Зона файлов

- `control-center/src/server/mcp-server.mjs`
- `control-center/test/v5-1-z2-001-visibility.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-626-ide-ui-app-token-meta.md`

## TaskPacket

- **req_id:** T-626, Z2-001-IDE-UI-Auth, Owner-Option-2
- **mode:** solo
- **max_steps:** 20
- **max_retries:** 2
- **budget_usd:** 0.5
- **generator_model:** gemini-helium-high
- **evaluator_model:** none
- **skip_style:** true

## Приёмка

- `injectAppTokenMeta(html, sessionToken)` в `control-center/src/server/mcp-server.mjs` инжектирует `<meta name="df-app-token" content="..." />` сразу после открывающего `<head>` для ресурсов `UI_RESOURCE_URI` и `TOKEN_WATCH_RESOURCE_URI`, не изменяя `<script>` или CSP `script-src 'sha256-...'`, и отбрасывает небезопасные символы токена.
- Регрессионные тесты в `control-center/test/v5-1-z2-001-visibility.test.mjs` проверяют `injectAppTokenMeta`, оба `ui://` ресурса, сквозной вызов `app_get_dashboard` + `approve_l3_gate` через `createIdeExtAppsTransport` и отсутствие утечки `sessionToken` в ответах `open_control_center` и `get_control_center_status`.
- Пройдены `control-center` (`ds:generate`, `ds:check`, `ds:audit`, `build`, `test`), `quality-gate` pre-push и CI на PR.
- Плагин `df-control-center` переустановлен через `scripts/install-control-center.ps1 -Force -StopRunningServer` и проверен `df doctor -Release -Json`.
