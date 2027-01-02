# T-624 — Shorten MCP Server Key to `cc` for Antigravity 64-Char Tool Name Limit

Статус: done

## Зона файлов

- `control-center/mcp_config.json`
- `control-center/test/t579-token-watch.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-624-mcp-server-key-64char-guard.md`

## TaskPacket

- **req_id:** MCP-64char-Limit
- **mode:** solo
- **max_steps:** 20
- **max_retries:** 2
- **budget_usd:** 0.5
- **generator_model:** gemini-helium-high
- **evaluator_model:** none
- **skip_style:** true

## Приёмка

- `control-center/mcp_config.json` uses compact server key `"cc"` (`mcp_df-control-center_cc_` = 25 chars vs previous 37 chars), restoring all 4 previously rejected MCP tools (`app_improvement_journal_action`, `df_import_radarscout_blueprint`, `app_self_hosted_runner_action`, `app_token_craft_guard_config`) under Antigravity's `^[a-zA-Z0-9_-]{1,64}$` limit without renaming any tool.
- `control-center/test/t579-token-watch.test.mjs` verifies the live `ListTools` output (`>= 53` tools) against `^[a-zA-Z0-9_-]{1,64}$` using the dynamic prefix read from `plugin.json` and `mcp_config.json`.
