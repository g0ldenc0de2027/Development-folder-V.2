# T-555 — Wave 6: ARBITER v2 Production Hardening (`refinery` SQLite Permits, OTLP/HTTP Exporter & `credential-broker` Forwarding)

- **Статус**: `done`
- **Ветка**: `task/T-555-arbiter-v2-production-hardening`
- **Цель**: Довести до боевого уровня оставшиеся 3 «хвоста» ARBITER v2 (`IMP-0066`): персистентное хранение одноразовых merge-permit'ов в SQLite + `createDefaultBatchTestRunner` (`refinery.mjs`), реальный OTLP/HTTP JSON экспорт span'ов (`otel-exporter.mjs`) и реальный upstream-форвардинг с инъекцией `Authorization`, удалением `x-df-*` и редакцией секретов (`credential-broker.mjs`), сохраняя честный барьер готовности `adr01=CALIBRATING, n=0/30`.

## Зона файлов

- `tasks/T-555-arbiter-v2-production-hardening.md`
- `tasks/INDEX.md`
- `orchestrator/src/merge-train/refinery.mjs`
- `orchestrator/src/telemetry/otel-exporter.mjs`
- `orchestrator/src/adapters/credential-broker.mjs`
- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/test/review-oracle-and-merge-train.test.mjs`
- `orchestrator/test/adapters-and-broker.test.mjs`
- `orchestrator/test/cli-wave3-subcommands.test.mjs`

## Критерии приёмки

- [x] `MergePermitRegistry({ db })` сохраняет потреблённые permit'ы в таблице `merge_permits_consumed` и блокирует replay после рестарта (`ERR_MERGE_PERMIT_ALREADY_CONSUMED`); `createDefaultBatchTestRunner` нормализует булевы/объектные/исключительные результаты.
- [x] `exportOtelSpan` честно пропускает отправку без `OTEL_EXPORTER_OTLP_ENDPOINT`, блокирует не-HTTP(S) URL, отправляет санитизированный OTLP/HTTP JSON на `/v1/traces` и честно сообщает HTTP-ошибки.
- [x] `CredentialBroker.startEgressProxy({ forwardUpstream: true })` форвардит запрос upstream после проверок DLP/SSRF/ZDR с DNS-пиннингом (`pinnedIps` / custom `lookup` + TLS SNI), подставляет `Authorization`, вырезает `x-df-*` и hop-by-hop заголовки и редактирует секреты в ответе/ошибке (`502`).
- [x] `cli-subcommands-extra.mjs` отражает `defaultBatchRunnerReady` и `otelHttpExporterReady`.
- [x] Тесты `orchestrator` (включая живой loopback HTTP OTLP и proxy forwarding), `NO-SHELFWARE`, `LAYER-BOUNDARY`, кросс-ревью `WorkBuddy hy4.1-flash`, `quality-gate.ps1` и Hosted CI зелёные.
