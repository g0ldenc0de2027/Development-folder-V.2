# T-281 — Quota Guard v3 (Seamless Relay), Online Waste Monitor, 3-Tier Watchdog, OTel и df-mcp orch_*

Статус: done

## Цель

Предотвратить бесцельное сжигание токенов и квот в фоновых волнах, обеспечить бесшовный перенос задач при исчерпании лимита канала и открыть сквозную наблюдаемость OpenTelemetry и внешнюю криптографическую ленту аудита.

## Ключевые механизмы и доноры

- **`Quota Guard v3` с гистерезисом + `Seamless Relay` (`Gemini-4-Hydrogen`, `Qoder v2.0`, `WorkBuddy ORCHESTRA v3.0`):** уровни канала `GREEN (>30%) -> AMBER (10–30%) -> RED (<=10%) -> BLACK (0%)`, возврат в `GREEN` только при `>=35%` и cooldown `>=15 мин` для сохранения prefix-кэша. При переходе в `RED`: 45с soft drain, фиксация diff в скрытую ссылку `refs/relay/<task>`, генерация `Handoff Capsule <= 800` токенов и атомарная передача локов другому совместимому с `data_class` `GREEN`-каналу (`CLI <-> API <-> IDE`).
- **`Online Waste Monitor` + `Anti-Thrash` + 12 SRE Stop Rules:** каждые 30 секунд расчёт 7 сигналов (`error_fingerprint` x3/x5, осцилляция `A->B->A` x2, `budget_pressure > 0.60` при `< 50%` AC, 0 прогресса за 8 шагов, сбои инструментов `> 20%`, молчание `15/45` мин, `context > 0.85`). Пороговое срабатывание останавливает холостой прогон и вызывает кросс-вендорный RCA.
- **3-Tier Watchdog (`gastownhall/gastown`, `OrchestratorInc/agent-orchestrator`):** `Witness` (30с, проверка `heartbeat` + `progress_cursor` с инвариантом `failed probe != death`), `Deacon` (2м, чистка зомби и истёкших лизов), `Dogs` (10м, фиксация шторма ретраев -> поднятие `stop_epoch`).
- **Telemetry, Receipts & `df-mcp` (`codewhale-hq/Codewhale`, OpenTelemetry GenAI):** экспорт спанов `gen_ai.*`, verifiable session receipts, зеркалирование событий во внешний append-only NDJSON с цепочкой `H(n)=sha256(H(n-1)||event)` вне зоны записи воркеров и добавление read-only инструментов `orch_*` в `scripts/lib/DfMcp.psm1`.
- **`Empirical Bayes P50/P80/P95` ETA, CLI-парсеры и сверка биллинга (`Gemini-4-Hydrogen §8.3–8.4`):** 2000 Монте-Карло итераций по Critical Path DAG с разделением `agentComputeHours`, `reviewAndGateHours` и `humanReviewWaitHours`, честным бейджем холодного старта `CALIBRATING (n < 15)`, парсерами локальных CLI-логов (архитектура `codeburn`/`tokscale` `MIT` без веб-UI) и алертом `P1` при почасовом расхождении с биллингом `> 3%`.
- **Кодовые механизмы передачи контекста и иерархии сторожей (`claw-orchestrator::handoff.ts`, `gastown::architecture.md`):** при `Seamless Relay` первичный запрос закрепляется целиком (`PINNED_OPENING_CHARS = 8_000`) с маркерами пропусков `omittedBefore` (без потери начала задачи и без правки приватных файлов провайдера); двухуровневый учёт ролей (`Portfolio/Town` vs `Project/Rig`), эфемерный сторож **`Boot`** для триажа/перезапуска зависшего `Deacon` и поведенческие eval-тесты сторожей.
- **7-кортеж корреляции, `OTel Attribute Allowlist` и `stuck detection` x4 (`GitHub Copilot 2026-11-18`, `OpenHands/software-agent-sdk::F05`):** сквозная корреляция `project_id/task_id/run_id/assignment_id/attempt_id/provider_call_id/commit_sha`; строгий allowlist атрибутов OTel + редактирование секретов/ПДн до экспорта (защита от *observability leakage*); отдельный детектор зацикливания на `4` идентичных парах `action/observation` независимо от `MaxIterationsReached`.

## Зона файлов

- `orchestrator/src/guards/quota-guard.mjs`
- `orchestrator/src/guards/seamless-relay.mjs`
- `orchestrator/src/guards/waste-monitor.mjs`
- `orchestrator/src/guards/stop-rules.mjs`
- `orchestrator/src/watchdog/supervisor-tiers.mjs`
- `orchestrator/src/telemetry/otel-exporter.mjs`
- `orchestrator/src/telemetry/audit-tail.mjs`
- `scripts/lib/DfMcp.psm1`
- `config/capability-map.json`
- `tests/df-mcp-regressions.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `orchestrator/test/guards-watchdog-and-relay.test.mjs`
- `tasks/T-281-quota-guard-waste-monitor-watchdog-and-otel.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- Смоделированное зацикливание (`Loop x3` и осцилляция `A->B->A`) прерывается `Online Waste Monitor` до исчерпания бюджета задачи.
- Падение квоты до `9%` автоматически переводит канал в `🔴 RED`, сохраняет коммит в `refs/relay/<task>` и продолжает задачу через `Handoff Capsule <= 800t` на резервном `GREEN`-канале.
- `audit-tail.mjs` обнаруживает подмену или удаление любой строки во внешнем NDJSON-журнале, а `df mcp smoke` подтверждает работу новых read-only инструментов `orch_*`.
