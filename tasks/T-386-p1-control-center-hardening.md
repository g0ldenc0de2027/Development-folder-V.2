# T-386 — P1 Control Center fixes (template action, schema validation, viewer Origin, esbuild guard, tool auth, config lock, redaction, PID lifecycle)

Статус: in_progress

## Зона файлов

- `tasks/T-386-p1-control-center-hardening.md`
- `scripts/install-control-center.ps1`
- `control-center/src/modules/template-evolution.mjs`
- `control-center/src/modules/extensions-system.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/core/project-viewer-bridge.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/redaction.mjs`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/process-supervisor.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- `P1-04` (`template-evolution.mjs`): передавать объект `roots` в `runDfCli` и читать `res.data ?? res.stdout`.
- `P1-05` (`extensions-system.mjs`, `fleet-models.mjs`, `mission-control.mjs`): добавить `additionalProperties: true` для `values`/`parameters.items`/`domainWeights` и `includeExternal` в `app_project_viewer_action`.
- `P1-06` (`project-viewer-bridge.mjs`): использовать `new URL(this.url).origin` в `refreshSnapshot()`.
- `P1-07` (`install-control-center.ps1`, `extensions-system.mjs`): восстановление `esbuild` при `-SkipNpmInstall` (offline `npm ci` или явная ошибка) и явная диагностика `REBUILD_PANEL_ESBUILD_PRUNED` в `app_rebuild_panel`.
- `P1-08` (`registry.mjs`, `app.mjs`): `_appToken` / `confirmAction` на `app_engineering_check(run_quality_gate)`, `app_mimo_desktop_gateway(talk|report_event)`, `app_cache_engine_action(...)`.
- `P1-09` (`config-store.mjs`): авто-очистка протухшего/мёртвого `.lock` в `withConfigLock`.
- `P1-10` (`mcp-server.mjs`, `redaction.mjs`, `token-craft-telemetry.mjs`): скрыть секретный `projectViewer.url` из model-visible ответов (`get_control_center_status`, `open_control_center`), матчить JSON-ключевые кавычки в `redactSecrets()`, маскировать `row.command`.
- `P1-11` (`process-supervisor.mjs`, `project-viewer-bridge.mjs`, `mcp-server.mjs`): не убивать завершившиеся jobs при PID reuse, проверять `project-viewer.ps1` на hydrated PID перед kill, отключать listeners после `settled`, останавливать орфан-процессы на `SIGINT`/`SIGTERM`/stdin-`close`.
- `npm run build`, `control-center.test.mjs` (`106+`), `tests/desktop-installer-checks.ps1`, и `scripts/quality-gate.ps1` проходят (exit 0).
