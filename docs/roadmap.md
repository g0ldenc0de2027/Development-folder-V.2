# План Development Folder V2

## Этап 0 — чистый GitHub foundation
- [x] Создать новый репозиторий без переноса истории и файлов V1.
- [x] Активировать ruleset main и read-only Actions permissions.
- [x] Включить GitHub secret scanning/push protection и Dependabot alerts/updates; dependency graph прямо проверяется через SBOM endpoint (SPDX-2.3), а не inferred из Dependabot.
- [x] Первый hosted CI прошёл; exact `quality-gate` от GitHub Actions App `15368` установлен как strict required status check и подтверждён live verifier.
- [x] Проверен полный initial diff; root commit `0641901e825fdede9e1fdabf3fa83078ce5ab8ad` опубликован в подтверждённо пустой remote.

## Этап 1 — specification readiness
- [x] Согласовать scope, матрицу ОС, стековые профили, локальную базу знаний, прогресс/ETA (`spec/ТЗ.md` `1.0.0-ready-v3`, `spec/СОСТОЯНИЕ.md`, `T-215`).
- [x] Исследовать ecosystem profiles по актуальным официальным источникам (`config/project-profiles.json`: 9 стеков, SBOM и версии toolchain проверены и задокументированы).
- [x] Обновить ТЗ, критерии приемки и readiness до `READY` для ядра Studio OS V3 и Dual-KB 2.0 с честной пометкой расширений `v2.0` как `DRAFT` (`T-215`).

## Этап 2 — надежное task lifecycle
- [x] Автоматизация создания worktrees и базового task lifecycle реализована в `scripts/df.ps1` (`df task new|list|scope|audit|gc`; `T-172`, `T-177`, `T-203`). FR-002/AC-007 сохраняют требования к полному циклу задачи.
- [x] Локальная проверка worktree и файловой зоны по карточке задачи действует в pre-push после [PR #8](https://github.com/g0ldenc0de2027/Development-folder-V.2/pull/8).
- [x] Сверять base SHA и live origin/main до commit/publish (`df task sync` и `baseSync` в `df doctor -Deep`/`-Release`; `T-214`).
- [x] Проверить реальные границы защиты GitHub Free (ruleset `main`, PR `quality-gate` от GitHub Actions App `15368`, push protection, публичный Dependabot SBOM SPDX-2.3 и локальный `scripts/verify-push-size.ps1`).

- [x] T-003 merged: PR #3, squash commit 9f98b28046ca605577e5a829e02818335f66174c; independent Antigravity review approved exact head. Historical pre-merge snapshot follows: T-003 remains open draft PR #3. Code-fix verification tuple: head 5c3eaf06dd5ee9a518659db015e4ffbc54b8a982, base c98a1922dee2dedeaed6eeb528d72098beb3a128, hosted run 43622066954 SUCCESS, event/test merge-result 5fb052c8094ceb3f530b306d8ba164416411d63f with exact parents. Copilot findings from bbd8abc (P2 copular false negative, P3 stale CI wording) were fixed in 5c3eaf0. Local quality gate and push preflight passed. GitHub Actions validates every later PR revision separately; fresh independent review on the latest PR head remains required and no GitHub-native review is present.
- [ ] Implement remaining no-App merge safeguards: owner remains the trust root; manual review and gate-change residual risk are documented in docs/github-workflow.md; evaluate any additional local-only controls separately.
- [x] Verify both account email safeguards before the next GitHub-generated merge (реализовано `df pr safeguards` для автоматической проверки noreply-идентичности, public-profile email и push-size/ruleset контролей; `T-220`).
- [x] Реализована fail-closed политика размера push и запрещённых бинарников (`scripts/verify-push-size.ps1` в `.githooks/pre-push` и PR CI; `T-178`, `T-203`; историческая исходная заметка на момент T-003: "No per-file blob or aggregate push-size gate exists yet"). Пороги проекта (10 MiB на файл, 40 MiB суммарно на diff) заданы ниже лимитов GitHub: [push protection skips public-repository pushes above 50 MB](https://docs.github.com/en/code-security/reference/secret-security/secret-scanning-scope), [single Git objects above 100 MB are blocked](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits), and [a push is capped at 2 GiB](https://docs.github.com/en/get-started/using-git/troubleshooting-the-2-gb-push-limit).
## Этап 3 — reusable project profiles
- [x] Сервер/web/API, сайты и dashboards (`ts-web`, `py-api`, `go-service`, `dotnet-api`, `rust-service`).
- [x] Mobile и desktop (`flutter-app`).
- [x] Data engineering, analytics, ML/AI (`py-data`, композитный `pyproject.toml`, `src/pipeline.py`; `T-214`).
- [x] Databases, queues, cache, search (`db-stack`, pinned `compose.data.yaml`, `postgres:17.2-alpine`, `redis:7.4-alpine`, `migrations/001_init.sql` и `DEPS_DB_FLOATING_IMAGE`; `T-214`).
- [x] CLI, libraries, integrations, infrastructure (`docker-infra`, `df new`, `mise.toml`, `.devcontainer`).
- [x] Для каждого из **9** профилей определены поддерживаемые версии, lockfiles, tests, security, офлайн CycloneDX 1.5 SBOM (`df deps audit` / `df deps sbom`, вкл. `pkg:oci/` для контейнерных сервисов) и CI; deployment-адаптеры под внешние облака и GPU/ML-кластеры вынесены за базовый контур (`v2.0`).

## Этап 4 — прогресс и база знаний
- [x] Измеримый denominator требований и приемки (закрыт для панели V2, `project-viewer` и ядра Studio OS V3 в `spec/ТЗ.md` `1.0.0-ready-v3`; `T-215`).
- [x] Фактическая скорость, прогноз сроков и неопределенность (модуль Worklog & Velocity `VEL-01`, сценарный календарный прогноз и история решений).
- [x] Безопасное подключение общей базы знаний с provenance, ACL и явным отказом при недоступности (`df kb recall -IncludeShared`, MCP `kb_recall`, `df kb promote`, fail-closed `KB_SHARED_UNAVAILABLE`; `T-209`).
- [x] Dashboard состояния эталона и создаваемых проектов (`project-viewer`, 18 тем WCAG 2.2 AA, 10 локалей, `df viewer sync`).

## Этап 5 — Personal Software Studio V3 (реализовано в T-172..T-264)

> Указанные ниже 16 команд CLI, 30 инструментов MCP и 30 регрессионных наборов относятся к [редакции от 6 декабря 2026 года](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/4a00f84089277ab42d6063846d3154eb9279c59a/docs/roadmap.md#L39-L43). В [сводке от 13 декабря 2026 года](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/41cc886c0e8b9ce6ee1c1252a79478beaae3d0b0/README.md#L5) указаны 18 команд CLI, 34 инструмента MCP (30 базовых и 4 расширения оркестратора) и 33 набора CI. Число 33 обозначает наборы проверок, а не отдельные тесты или шаги GitHub Actions.

- [x] Единый CLI `scripts/df.ps1` (**16** базовых команд этапа 5; актуально **18** команд с учётом `df template` и `df orch`), автоматический task lifecycle (`df task new|list|scope|sync|audit|gc|packet|index`, включая `-IncludeMergedWorktrees` и аудит зависших слитых карточек), push-size / banned-artifact gate (`scripts/verify-push-size.ps1` в pre-push и PR CI) и проверка account/merge safeguards (`df pr safeguards`; `T-220`).
- [x] Dual-KB 2.0 (`KbIndex.psm1` на `winsqlite3.dll`: FTS5, `AsOf`, граф, `Mental Models` с `derivedFrom`, Schema 2 совместимая со Schema 1, O(1)-кэш SHA корпуса, федеративный поиск `-IncludeShared`, `df kb promote`, `df kb inbox list|show|validate|reject`, федеративный `df kb doctor`, триаж `kb_inbox.py` reject/accept в общей БЗ, ACL-изоляция и безопасный офлайн multi-format ingest Tier A/B через `KbIngest.psm1` `df kb capabilities|ingest` с защитой от zip-bomb, XXE, active PDF и секретов) и принятый в канон локальный корпус (**27** записей `accepted` в `knowledge/catalog.json` + **17** канонических записей общей БЗ).
  - Источник чисел: [T-313 от 2026-12-10](../tasks/T-313-sync-shared-kb-17-records.md). Число 17 относится к этому снимку, а не к текущему размеру общего каталога.
- [x] Локальный stdio Control Plane `df-mcp` (**30** базовых инструментов этапа 5; актуально **41** с учётом `orch_*` из `T-281` и `design_*` из `T-405`, с серверной нормализацией egress/NDA и полными SDD/Handover-проверками), DF Control Center v1.0.0 MCP App (`control-center/` с `package-lock.json` и CI), синхронизация AI-адаптеров (`df agents sync`), фабрика проектов (`df new` на **9** стеков с атомарным staging и SHA-pinned CI), клиентская сдача (`df handover` с clean-room Git SHA, `-VerifyClaims` и `SaaS` allowlist) и бэкапы (`df backup run|verify|drill|keygen|sign|verify-sig`) с криптографической подписью ECDSA NIST P-256 + SHA-256 (`StudioSigning.psm1`), аудит зависимостей и SBOM по `package-lock.json`/`pnpm-lock.yaml`/`uv.lock`/`Cargo.lock` (`df deps audit|sbom`) и vault клиентских профилей (`df profile`).
- [x] Монитор проекта (`18` тем WCAG 2.2 AA вкл. `.heat-3`/`.heat-4` `--vel-heat-ink`, все 10 локалей Rule 15 с RTL `<bdi>` и `87` ключами i18n = `870` строк, панели `/studio`, `/studio-kb`, неблокирующий `POST /refresh`, Worklog & Velocity, `FixedTimeEquals` token check) и полный параллельный `quality-gate.ps1` (**30** базовых регрессионных наборов этапа 5; актуально **33** PowerShell-набора + `orchestrator`/`desktop` Node-тесты + Control Center CI `npm ci && npm run build && npm test` + `sh -n .githooks/*` + проверка всех `.psm1`/`.psd1`).
- [ ] Отложенные расширения `v2.0`: внешние OCR/ASR-воркеры (Tier C/D fail-closed без OCR), автономные write-capable адаптеры агентов (из `T-013`) и облачный HSM release signing.

## Этап 6 — ARBITER Multi-Agent Orchestrator v2.0 (`T-271`..`T-288`)
Подробная сводная архитектура, матрица 42 живых GitHub-доноров (+ 4 проверенных red-line/архивных репозитория на 2026-12-07) и перечень из 31 отобранного механизма зафиксированы в [orchestrator-v2-blueprint.md](orchestrator-v2-blueprint.md).
- [x] `T-271`: Ядро `ARBITER` SQLite WAL Ledger (`node:sqlite`), детерминированная машина состояний, `model_telemetry_stats`, SHA-256 hash-chain событий и CLI `df orch` ([T-271](../tasks/T-271-arbiter-core-ledger-wal.md)).
- [x] `T-272`: Полный парк ИИ (`19` провайдеров, `🟢/🔴`, выбор модели, каналы `IDE/API/CLI`, `Lead Write-Capable` и SVG-аналитика) в `DF Control Center` ([T-272](../tasks/T-272-control-center-full-fleet-analytics.md)).
- [x] `T-273`: Автономная `node:sqlite`-фикстура в тестах `DF Control Center` для standalone-установки ([T-273](../tasks/T-273-control-center-standalone-sqlite-test.md)).
- [x] `T-274`: Добавление `Muse Wonder Full (Max)` и `Ergo (Amazon)` в каталог и тарифы `DF Control Center` — итого `21` провайдер (`3` Primary + `18` Extended) ([T-274](../tasks/T-274-control-center-add-muse-and-ergo.md)).
- [x] `T-275`: Синтез всех исследовательских отчётов, аудит живых GitHub-доноров (2026-12-07) и формирование бэклога `T-276..T-284` ([T-275](../tasks/T-275-orchestrator-v2-blueprint-and-backlog.md)).
- [x] `T-276`: Transactional Permits, Budget Invariant (`CPAO`), 4-State Effect Outbox, Crash Recovery и Codex Pilot Protocol ([T-276](../tasks/T-276-arbiter-permits-outbox-and-budget-tx.md)).
- [x] `T-277`: Windows Process Runtime (`Job Objects`, `ConPTY`, Reparse Guard), Pull-Only Git с трейлерами, `Anti-Trust-Handoff` и `Anti-MALFEX` ([T-277](../tasks/T-277-windows-runtime-job-objects-and-pull-only-git.md)).
- [x] `T-278`: Протокольные адаптеры (`ACP`, `MCP v2`, `A2A v1.0.1`, HTTP/WS), синхронизация `models.dev`, 7-Fixture Conformance и Host-Side Credential Broker ([T-278](../tasks/T-278-acp-a2a-api-adapters-and-credential-broker.md)).
- [x] `T-279`: Context Compiler (`ctxpack.json` + `tree-sitter`), параллельный `write_set` DAG, режим `Lead Write-Capable` и `CR-Engine` ([T-279](../tasks/T-279-context-compiler-dag-scheduler-and-cr-engine.md)).
- [x] `T-280`: `Sealed Test Vault` (`Red-First`), двухуровневое кросс-вендорное ревью (`5-axis`, калибровка), `Reactions` и бисектирующий `Merge Train` ([T-280](../tasks/T-280-sealed-test-vault-cross-review-and-bisecting-merge-train.md)).
- [x] `T-281`: `Quota Guard v3` (`Seamless Relay`), `Online Waste Monitor`, 3-уровневый Watchdog, `OTel gen_ai.*` и `orch_*` в `df-mcp` ([T-281](../tasks/T-281-quota-guard-waste-monitor-watchdog-and-otel.md)).
- [x] `T-282`: Exception-First `5-Second Cockpit`, Live Swarm Board, SVG-аналитика и 4-стадийный карантин скиллов в `DF Control Center` ([T-282](../tasks/T-282-control-center-exception-cockpit-and-swarm-board.md)).
- [x] `T-283`: Жёсткая изоляция `Phase B2` (`df_worker` / Docker), 4-актная клиентская приёмка и 28-тестовый сьют `ORCH-01..28` ([T-283](../tasks/T-283-hard-isolation-b2-client-contour-and-orch-conformance.md)).
- [x] `T-284`: Сборка и подпись десктопного Windows `.exe` инсталлятора `DF Control Center + ARBITER` ([T-284](../tasks/T-284-desktop-exe-installer-packaging.md)).
- [x] `T-285`: Углублённый синтез отчёта `Gemini-4-Hydrogen`, живой аудит 10 новых GitHub-доноров (`32` всего), механизмы № 21–27 и расширение бэклога ([T-285](../tasks/T-285-gemini-hydrogen-synthesis-and-donors.md)).
- [x] `T-286`: Полиглот-фабрика стеков `stack-profile.v1.json`, портативный `mise.exe` и worktree-безопасные общие CAS-кэши для 9 стеков ([T-286](../tasks/T-286-polyglot-stack-profile-and-mise-worktree-caches.md)).
- [x] `T-287`: Самоэволюция навыков (`SkillRL`, оффлайн `SkillsBench` при `reuse >= 3`), би-темпоральная БЗ (`OptMem TREE/`) и `Freshness Radar` ([T-287](../tasks/T-287-skillrl-bitemporal-kb-and-freshness-radar.md)).
- [x] `T-288`: Синтез отчёта `GitHub Copilot (2026-11-18)`, глубокий аудит 14 GitHub-конкурентов (`42` проверенных OSS-донора всего), механизмы № 28–31 и усиление карточек `T-276..T-283` ([T-288](../tasks/T-288-copilot-report-and-14-github-donors-audit.md)).

## Этап 7 — Cross-IDE Episodic Memory & Smart Handoff (`M1 READY · T-396 / M2–M3 DRAFT`)
[Спецификация и критерии приёмки](../spec/cross-ide-memory.md) (`CEM-001`..`CEM-010`). Цель — продолжить ту же задачу в другой IDE без копирования всей истории. Гейт входа закрыт (`df task gc`, разбор `data/knowledge/inbox`, `df backup drill`, сквозной пилот `df new -> df handover`, допуск `M1` зафиксирован в `spec/СОСТОЯНИЕ.md`).
- [ ] `M1` — реализован в памяти `DF Control Center` (`T-396`, выключен по умолчанию): локальный бриф RU/EN между Codex и AntiGravity, предпросмотр без записи/сети/буфера обмена и автотесты приёмки. Остаётся ручной парный пилот (6+ переключений) для замера целевой медианы экономии времени от 30% без потери критичных данных.
- [ ] `M2` — если ручного отбора недостаточно, проверить поиск SQLite FTS5 только по одобренным материалам проекта. Подключать источники по одному, без общего сканирования и автоматического расширения поиска.
- [ ] `M3` — по результатам измерений решить, нужны ли версии карточек и усложнение поиска. Модели требуют отдельного решения. Квоты не входят в ядро передачи.
