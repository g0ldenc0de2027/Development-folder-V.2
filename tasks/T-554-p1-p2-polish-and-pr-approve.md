# T-554 — Wave 5: Close Remaining P1/P2 Tails, Real `gh pr review --approve`, Desktop Log/Freshness/Installer Parity & MCP/Orchestrator Fixes

- **Статус**: `done`
- **Ветка**: `task/T-554-p1-p2-polish-and-pr-approve`
- **Цель**: Закрыть все оставшиеся P1/P2 хвосты аудита A3: реальный подтверждённый `gh pr review --approve` (`app_approve_pr`), паритет `logs-scoreboard` (`jobs`/`logFiles`) и честный отказ на `app_check_cli_freshness`/`app_scan_free_models` в Desktop, автосборка UI в `build-desktop-installer.ps1`, динамические значения в `design-studio-quick-modal`, реальная ставка тарифа в `compress_output`, проверка `df-mcp.ps1` в `list_catalog`, честный `ok` в `getRadarBridgeStatus`, `MCP_INVALID_LIMIT` и разделение `fast`/`quick` в `DfMcpToolCall.ps1`, а также исправление `actionRisk` → `risk` в `cli-subcommands-extra.mjs`.

## Зона файлов

- `tasks/T-554-p1-p2-polish-and-pr-approve.md`
- `tasks/INDEX.md`
- `control-center/capabilities.json`
- `control-center/scripts/build-ui.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/core/radar-scout-bridge.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/design-studio-quick-modal.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`
- `control-center/test/commercial-ideas-radar.test.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `scripts/build-desktop-installer.ps1`
- `scripts/lib/DfMcpToolCall.ps1`
- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/test/cli-wave3-subcommands.test.mjs`

## Критерии приёмки

- [x] `app_approve_pr` (`confirmed-write`) проверяет живой `headRefOid`, блокирует несовпадение SHA (`PR_HEAD_SHA_MISMATCH`), вызывает `gh pr review --approve` и открывается из UI через `confirmModal`.
- [x] Desktop `logs-scoreboard` возвращает `jobs` и `logFiles` (safe `readdirSync`), `app_check_cli_freshness`/`app_scan_free_models` честно возвращают `ok: false`, `app_project_analytics_query` возвращает `readOnly: true, forecastsAvailable: false`; `build-desktop-installer.ps1` автопересобирает устаревший/отсутствующий `dist/app.html`.
- [x] `run-cache-diagnostic` без фейкового `100/100` (и модель `gpt-6.3-astra`), `design-studio-quick-modal` читает реальные `stats`/`preferences`, `compress_output` использует `resolvePricingRate` с `rateSource`, `list_catalog` проверяет `df-mcp.ps1` (`bridgeReady`), `getRadarBridgeStatus` честно ставит `ok: mode !== 'unavailable'`.
- [x] `DfMcpToolCall.ps1` валидирует `limit` (`1..500`, `MCP_INVALID_LIMIT`) и разделяет `gate_run` `fast`/`quick` (`scope: 'in_process_static'`).
- [x] `cli-subcommands-extra.mjs` передаёт `risk: 'high'` в `evaluateConfirmationPolicy` (`confirmationPolicySample.decision === 'CONFIRM'`).
- [x] Все тесты (`control-center`, `desktop`, `orchestrator`), `ds:audit` (`10.0/10 [PREMIUM]`), `AT-DS-11` (`<= 1,386,677 B`), `NO-SHELFWARE`, `LAYER-BOUNDARY`, кросс-ревью `WorkBuddy hy4.1-flash`, `quality-gate.ps1` и Hosted CI зелёные.
