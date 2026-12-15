# T-402 — Harden Control Center MCP security/shutdown, cache concurrency, telemetry perf, and installer locks

Статус: in_progress

## Зона файлов

- `tasks/T-402-harden-cc-core-security-perf-installer.md`
- `tasks/T-401-harden-todo-planner-and-overlay.md`
- `tasks/INDEX.md`
- `scripts/install-control-center.ps1`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/modules/projects-factory.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/modules/extensions-system.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/components.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- Исправлены P0 находки ядра и инсталлятора DF Control Center:
  - `scripts/install-control-center.ps1`: добавлен `-StopRunningServer`, preflight-проверка блокирующих процессов до `npm ci`/сборки/тестов, ретраи swap `Move-Item`, безопасный rollback при сбое, очистка устаревших `*.staging.*`/`*.prev.*` папок мёртвых PID.
  - `mcp-server.mjs`: редукция секретного bearer-token URL в `project-analytics.url` (наряду с `mission-control.projectViewer.url`), корректное async завершение по `SIGINT`/`SIGTERM`/`stdin end` (`server.close()` + `supervisor.emergencyStopAll()` + `projectViewer.stop()` + `process.exit(0)`), сохранение кэша дашборда для явно read-only вызовов.
  - `cache-engine.mjs` & `config-store.mjs`: сериализация записей по пути файла (устраняет гонку `Promise.all` в `recordLocalCacheSaving` и `LocalCasCache`), ретрай `rename()` на Windows `EPERM`/`EBUSY`, удаление флага `/g` у `VOLATILE_RE`, лимит размера записи CAS, `cas_get` в `isMutatingInvocation`.
  - `registry.mjs` & модули: fault-isolation `getSummary()` на каждый модуль; единые мемоизированные `getWorkspaceTargets()` и `getProjectViewerStatus()` в `sharedCtx` вместо повторных сканов/PS-процессов; короткий TTL для `usage-economics`.
  - `telemetry-collector.mjs`: `let partial` + `break` при отсутствии `zstd`, отказ от кэширования ошибок чтения (DeepSeek/Kimi/GrokBot), очистка Cursor `state.vscdb` cache key от `aiCodeHashes`, LRU-обновление и рост `MAX_TELEMETRY_CACHE_ENTRIES = 3200`, честный `partial` в MiniMax при `>= 20000`.
  - UI (`app.mjs`, `engineering-views.mjs`, `components.mjs`): защита открытых форм/чекбоксов от 5с автообновления и отложенный `pendingBackgroundRender`, сохранение каретки и фокуса (`#log-search-input`, `Ctrl+K`), сохранность форм Дровера/Фабрики/ТЗ/БЗ, `confirmModal` для удаления тикетов/расширений/CAS, `fmtElapsed` без `NaN:NaN`, удаление `preserveAspectRatio="none"` у SVG с текстом.
- `npm run build` (`< 2 MiB`, без `onclick=`), `npm test` и `tests/desktop-installer-checks.ps1` проходят без ошибок.
