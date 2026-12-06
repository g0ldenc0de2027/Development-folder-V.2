# T-258 — Control Center reliability, performance, and CI integration

Статус: in_progress

## Зона файлов

- `tasks/T-258-control-center-ci-perf.md`
- `.github/dependabot.yml`
- `.github/workflows/quality-gate.yml`
- `config/runtime-support.json`
- `control-center/package.json`
- `control-center/package-lock.json`
- `control-center/default-extensions.json`
- `control-center/pricing-catalog.json`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/process-supervisor.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/df-runner.mjs`
- `control-center/test/control-center.test.mjs`
- `scripts/df.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- Зафиксированы точные версии зависимостей в `control-center/package.json` (`engines`, `license`) и закоммичен `control-center/package-lock.json`; добавлены `control-center/default-extensions.json` и явные пометки `referenceOnly` / `isTemplateEstimate` в `control-center/pricing-catalog.json`.
- В `control-center/` реализованы: 10s TTL-кэш `get_control_center_status` с инвалидацией при мутациях, параллельный сбор сводок модулей (`Promise.all`), single-flight + sequence-guard + динамический `getViewerPort()` в UI, стриминговый разбор JSONL с mtime/size-кэшем и флагом `partial`, LRU-лимит `MAX_RETAINED_JOBS = 100` и fallback поиска `pwsh` в `ProcessSupervisor`, оптимистичный CAS (`revision` / `_expectedRevision` / `_expectedUpdatedAtUtc`) в `ControlConfigStore`, структурные поля `processOk`/`payloadValid`/`gateStatus`/`timedOut` в `df-runner.mjs` и версия транспорта `1.0.0`.
- В `.github/workflows/quality-gate.yml` добавлены CI-проверка `control-center` (`npm ci`, `npm run build`, `npm test`), вызов `verify-pr-merge-result.ps1` через `$pwshExecutable`, allowlist веток Dependabot с сохранением `verify-push-size.ps1` и fail-closed ошибка при отсутствии `node` в синтаксической проверке viewer JS.
- В `.github/dependabot.yml`, `config/runtime-support.json` и `scripts/df.ps1` (`df doctor -Release` -> `nodeRuntime`) добавлена политика и проверка Node/npm.
- Все 11 тестов `control-center/test/control-center.test.mjs`, все 30 наборов `scripts/quality-gate.ps1` (`QUALITY-GATE=PASS`) и hosted CI на PR пройдены.
