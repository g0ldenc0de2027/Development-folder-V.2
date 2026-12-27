# T-579 — Live Side-Pane «Token Watch» Widget in DF Control Center

- **Status:** In Progress
- **Branch:** `feat/T-579-token-watch-widget`
- **Owner:** Antigravity Lead + Multi-AI Fleet

## Цель
Встроить в `DF Control Center` компактную живую панель **«Token Watch»** (`aux_pane` + `global` MCP App entrypoint `ui://df-control-center/token-watch.html`) с визуальным светофором (`Норма / Внимание / Перерасход`) и настраиваемыми порогами для раннего обнаружения перерасхода токенов и квоты Antigravity с **нулевым расходом токенов LLM** на фоновый опрос (`app`-only tool `app_token_watch`).

## Зона файлов
- `control-center/design-system/token-watch.dna.json`
- `control-center/design-system/token-watch.uispec.json`
- `control-center/src/core/token-watch.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/token-watch-app.mjs`
- `control-center/src/ui/token-watch.css`
- `control-center/src/ui/token-watch-template.html`
- `control-center/scripts/build-ui.mjs`
- `control-center/capabilities.json`
- `control-center/package.json`
- `control-center/test/t579-token-watch.test.mjs`
- `scripts/install-control-center.ps1`
- `scripts/verify-no-shelfware.mjs`
- `tasks/T-579-token-watch-side-pane-widget.md`

## Критерии приёмки
1. `design_synthesize` + `design_validate_uispec` (`0` blockers, `0` warnings) и `npm run ds:check && npm run ds:audit` → `PREMIUM 10/10` (`0` блокеров, `0` находок), включая `src/ui/token-watch-app.mjs`.
2. Все имена MCP-инструментов укладываются в лимит Antigravity `<= 64` символов с префиксом `mcp_df-control-center_control-center_` (`open_token_watch` = 53, `app_token_watch` = 52).
3. Живой расчёт светофора: прогноз 5h-квоты за 2.5ч, контекст активного чата, доля `Neon` и детектор `XHigh`, `KV-Cache Hit %` + холодные промахи `cr = 0`, сверка `language_server.log` vs `transcript.jsonl` на скрытые утечки, 6-барный график темпа и плотность работы.
4. Настраиваемые пороги сохраняются атомарно (symlink-safe) в `<dataDir>/token-watch-config.json` через `app_token_watch` с защитой `_appToken` (`authenticated-write` для `save_config`/`reset_config`, `public-read` для `poll`/`get_config`).
5. Полные гейты: `npm run verify` (`ds:check`, `ds:audit`, `build`, `npm test`), `verify-no-shelfware.mjs --mode block`, RO cross-review другим семейством ИИ, установка плагина `install-control-center.ps1` и обновление MCP-сервера.
