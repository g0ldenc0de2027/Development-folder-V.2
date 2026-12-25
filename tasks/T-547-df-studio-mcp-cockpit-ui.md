# T-547 — DF Studio MCP Cockpit UI (All 41 `df-studio` Tools)

Статус: done

## Цель
Вывести все **41** инструмент `df-studio` MCP из `config/studio-registry.json` в премиальный UI-кокпит внутри **DF Control Center** (`spec-gate-security` + `Ctrl+K`), закрывая находку `IMP-0070`:
1. Единый каталог `control-center/src/core/df-studio-mcp-catalog.mjs` (чистый ESM без `node:*`, 6 категорий, 41/41 паритет с `config/studio-registry.json`, декларативные формы параметров, строгая санитизация аргументов).
2. 100% Default-Deny классификация `app_df_studio_mcp_action` в `control-center/src/core/tool-auth-policy.mjs` (`list_catalog` → `public-read`, 40 read-only/preview инструментов → `public-read`, `kb_capture_draft` → `confirmed-write`, прочие/неизвестные → `authenticated-write`).
3. Безопасный single-shot stdio JSON-RPC мост к `scripts/df-mcp.ps1` в `control-center/src/modules/spec-gate-security.mjs` (чистый `GIT_*` env, лимиты таймаута и буфера, редактирование секретов, журнал оператора) + регистрация в `control-center/capabilities.json` (43/43 = 100%).
4. Премиальная панель `control-center/src/ui/views/df-studio-mcp-panel.mjs` (0 inline `style=`, только `dfIcon`, `esc()` для всех динамических строк, ARIA, фильтр категорий, поиск, динамические поля, confirmation gate для `write-gated`, история последних 5 запусков) + добавление `df-studio-mcp-panel.mjs` и `mimo-gateway-panel.mjs` в `ds:audit` (`10.0/10 [PREMIUM]`).
5. Интеграция в `engineering-views.mjs`, `dual-mode-click-actions.mjs` и `command-palette.mjs` (`act:df-studio-mcp`, скрыт в read-only Desktop режиме).

## Зона файлов

- `tasks/T-547-df-studio-mcp-cockpit-ui.md`
- `tasks/INDEX.md`
- `control-center/src/core/df-studio-mcp-catalog.mjs`
- `config/pure-l1a-manifest.json`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/capabilities.json`
- `control-center/src/ui/views/df-studio-mcp-panel.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/styles.css`
- `control-center/package.json`
- `control-center/test/df-studio-mcp-cockpit.test.mjs`

## Приёмка

- `npm --prefix control-center run ds:generate && npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit` → **`10.0/10 [PREMIUM]`** (`0` блокеров, `0` находок).
- `npm --prefix control-center run build && npm --prefix control-center test` — 100% PASS (включая `df-studio-mcp-cockpit.test.mjs`, `architecture-guards.test.mjs`, `no-shelfware-audit.test.mjs`, `runtime-default-deny-auth.test.mjs`).
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block` → **`NO-SHELFWARE=PASS (sleeping=0; unwired=0; deadUiActions=0; unwiredTools=0)`**.
- `IMP-0070` закрыт в Журнале улучшений.
