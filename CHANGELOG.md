# Changelog

Все заметные изменения Development Folder V2 / Studio OS V3 фиксируются здесь.

## Unreleased

- **Транзакционные Permits, бюджетный инвариант (`CPAO`), 4-осевой Outbox, `/pause` vs `/interrupt`, `SIGKILL` recovery, Codex Pilot Parser и телеметрия усилия/свежести CLI (`T-276`):** схема `ARBITER` (`schema.mjs`, `db.mjs` с безопасной миграцией `v1 -> v2`) расширена таблицами `permits`, `reservations`, `project_budgets`, `dispatch_outbox`, `pilot_submissions`, полями `effort_level` и свежести CLI (`cli_version`, `cli_latest_version`, `cli_freshness_status`, `cli_last_checked_utc`) в `telemetry-store.mjs`; внедрены `permits.mjs`, `budget-tx.mjs` (`UNKNOWN != 0`, `CPAO`, сохранение `UNRESOLVED` при смене `spec_epoch`), `pilot-parser.mjs` (`Assignment-Echo ACK`, `C1..Cn -> S0..Sn`, блок неизмеренных ускорений, `LATE_AUDIT`, `QUARANTINED_DIVERGENCE`) и Single-TX `dispatchTaskWithPermit` / `pauseRun` / `interruptRun` / `markExternalEffectTimeout` / `resolveEffectReadBack` / `openRevision` в `state-machine.mjs` (`11/11` тестов `orchestrator/` после живого кросс-вендорного ревью через `codex exec`).
- **Синтез отчёта `GitHub Copilot (2026-11-18)` и глубокий аудит 14 GitHub-конкурентов (`T-288`):** в [orchestrator-v2-blueprint.md](docs/orchestrator-v2-blueprint.md) добавлены 10 проверенных OSS-доноров (`42` всего, включая `OpenHands/software-agent-sdk`, `microsoft/agent-framework`, `langchain-ai/langgraph`, `crewAIInc/crewAI`, `SWE-agent`, `mini-swe-agent`, `MetaGPT`, `temporalio/temporal`, `PrefectHQ/prefect`, `SWE-bench`), уточнены лицензионные red-lines по дословным текстам (`langgenius/dify` Modified Apache-2.0 с запретом multi-tenant и лого, `n8n-io/n8n` SUL 1.0 + `.ee.`, `microsoft/autogen` `archived: true`, `BerriAI/litellm` `NOASSERTION`), дополнен кодовый разбор `§2.2` (`OpenHands` F05/F08 `/pause` vs `/interrupt`, `confirmation_policy`, `<secret-hidden>`; `agent-framework` anti-TOCTOU проверка PR с `previous_filename` и лимитом `3000` файлов; `litellm` `cost-map-guard.yml` и `no-claude-directory.yml`; урок `GitLab Duo setup_script`), добавлены механизмы № 28–31 и обогащены карточки `T-276`, `T-277`, `T-278`, `T-280`, `T-281`, `T-283` + [roadmap.md](docs/roadmap.md).
- **Расширение архитектуры `ARBITER v2` по отчёту `Gemini-4-Hydrogen`, 10 новым GitHub-донорам и глубокому разбору исходников конкурентов (`T-285`):** в [orchestrator-v2-blueprint.md](docs/orchestrator-v2-blueprint.md) добавлены 10 проверенных доноров (`32` всего), security/лицензионные ограничения (`ruvnet/ruflo` `CVE-2026-59726`, `mcp_agent_mail_rust` `NOASSERTION`, `OptMem`/`swarm-tools` `NONE`, `BMAD-METHOD`, `Cockpit-tools` `CC BY-NC-SA 4.0`), новый раздел `§2.2` со статическим кодовым разбором 10 GitHub-конкурентов (`claw-orchestrator`, `agent-orchestrator`, `gastown`, `beads`, `AionUi`, `paperclip`, `omnigent`, `symphony`, `vibe-kanban`, `OpenSpec`) и механизмы № 21–27; обогащены карточки `T-277..T-284`, обновлена секция Этап 6 в [roadmap.md](docs/roadmap.md) и добавлены задачи `T-286..T-287`.
- **Мастер-архитектура ARBITER v2, аудит GitHub-доноров (2026-12-07) и бэклог `T-276..T-284` (`T-275`):** лучшие решения из всего корпуса исследований (`DeepSeek v1.0`, `WorkBuddy ORCHESTRA v3.0`, `Qoder v2.0`, `Manus R3`, `Copilot R3`, `Kiro`, `ZCode`, `MiMo`, `Gemini-4`, `Kimi`, `Codex Pilot v1.0`, протоколы/проекты) и живого аудита 22 GitHub-репозиториев сведены в [orchestrator-v2-blueprint.md](docs/orchestrator-v2-blueprint.md), добавлен Этап 6 в [roadmap.md](docs/roadmap.md) и оформлены 9 карточек задач `T-276..T-284` в `tasks/`.
- **Новые ИИ в парке `DF Control Center` (`T-274`):** в встроенный каталог (`21` провайдер: `3` Главных + `18` Рабочих) и справочник тарифов добавлены `Muse Wonder Full (Max)` (`muse-wonder`) и `Ergo (Amazon)` (`ergo`, включая поддержку в `Kiro`) с выбором моделей, каналов `IDE/API/CLI` и индикацией 🟢/🔴.
- **Автономная фикстура тестов `DF Control Center` (`T-273`):** в `control-center/test/control-center.test.mjs` тестовый ARBITER SQLite WAL `.work/arbiter/runtime.sqlite` теперь создаётся напрямую через встроенный `node:sqlite` без импорта `../orchestrator/`, что обеспечивает чистый прогон тестов при standalone-установке плагина через `scripts/install-control-center.ps1 -Force`.
- **`DF Control Center` — полный парк 19 ИИ (🟢/🔴, модели, `IDE/API/CLI`, Lead-запись, SVG-аналитика и мост `ARBITER`, `T-272`, Фаза B):** встроенный каталог расширен до `19` провайдеров (`3` Главных + `16` Рабочих, включая `Genspark`, `Devin`, `Zed`, `Cursor`, `Manus`, `Perplexity` и `ZCode` `2+` слота); добавлены строгий индикатор готовности `🟢 Готов / 🔴 Выкл или Проблема`, мгновенный 1-клик тумблер включения, переключатель каналов `IDE | API | CLI`, настройка `Lead может писать код (LEAD_HYBRID)`, потолок волны до `32` слотов, read-only мост `arbiter-bridge.mjs` к `.work/arbiter/runtime.sqlite`, а также `SVG Model Leaderboard`, `Channel Donut SVG`, матрица `Провайдер × Домен` и сортируемая таблица моделей.
- **Фундамент ARBITER (`T-271`, Фаза A):** добавлен локальный транзакционный SQLite WAL ledger (`orchestrator/` на Node.js ESM + встроенный `node:sqlite`, zero external deps) с машиной состояний `Task / Assignment / Run`, `write_set` проверкой коллизий, `fencing_token`, CAS `expected_version`, SHA-256 hash-chain событий, таблицей телеметрии `model_telemetry_stats` (строгая фильтрация `enabled + GREEN`), 5 хаос-тестами (`npm test`), командой `df orch` (`18` команд CLI) и CI-шагом в `quality-gate.yml`.

## 1.0.0-v3.22 — 2026-12-07

### Единая панель DF Control Center, визуальный паспорт сроков/цены и интеграция с `df new` (`T-268`..`T-270`)
- **Связка фабрики `df new` со стартовым планом, автообнаружение `Projects/*` и релиз `1.0.0-v3.22` (`T-270`):** `New-DfProject` (`ProjectFactory.psm1`, `scripts/df.ps1`) автоматически формирует стартовый паспорт сроков и бюджета `plan/project-plan.json` и секцию `Initial Schedule & Budget Baseline` в `spec/delivery-brief.md` (с поддержкой `-StartDate`, `-PlannedTasks`, `-PlannedHours`, `-HoursPerDay`, `-WorkDaysPerWeek`, `-RateRub`, `-PlannedAiUsd`, `-RiskBufferPct`); `DF Control Center` (`projects-factory.mjs`, `project-analytics.mjs`, `analytics-views.mjs`, `engineering-views.mjs`) автоматически обнаруживает проекты из `Projects/` (`workspace_auto`) без ручного редактирования реестра, синхронизирует `plan/project-plan.json` с диска через `app_save_project_plan`, исправляет подсчёт блокеров в Donut задач и держит офлайн-калибратор доступным с 1-го дня.
- **`DF Control Center` — паспорт сроков/цены от приёмки до сдачи, графики Дни/Недели/Месяцы и диаграммы хода разработки (`T-269`):** добавлен движок [project-lifecycle.mjs](control-center/src/core/project-lifecycle.mjs) и настройка стартового плана `app_save_project_plan`, визуальная дорожная карта этапов, двойная шкала `Время vs Объём (SPI)`, комбо-диаграмма прогресса, Burndown сгорания остатка, кольцевые Donut-диаграммы задач/бюджета, сводная таблица хода разработки (`По дням | По неделям | По месяцам | Всё время`), управленческий вердикт и исправление привязки полей `ProjectVelocity.psm1`.
- **`DF Control Center` — единая панель с двухуровневым меню и встроенной аналитикой проекта (`T-268`):** переработаны шапка и навигация на главное верхнее горизонтальное меню (`5` групп) + контекстное левое вертикальное подменю (`15` представлений); внутрь панели перенесены сроки, готовность объёма, стоимость в `₽ / $` с курсом ЦБ РФ, `Worklog & Velocity` и калибратор (`project-analytics.mjs`, `analytics-views.mjs`) поверх `ProjectViewerBridge`, а также раздел `Эволюция Эталона (df template)` (`template-evolution.mjs`).

## 1.0.0-v3.21 — 2026-12-07

### Двусторонняя эволюция Эталона, ECDSA-подписи, Control Center Telemetry Fix и LPT CI (`T-267`)
- **Двустороннее обновление и откат (`TemplateFeedback.psm1`, `spec/template-feedback.md`):** добавлены `df template check-updates`, `df template upgrade` (3-way conflict detection по baseline SHA + fail-closed `TEMPLATE_UPGRADE_CONFLICTS` + локальный rollback snapshot) и `df template rollback -BackupId`, обновляющие управляемый слой Эталона на рабочих копиях без затирания продуктового кода.
- **Криптографическая подпись и пиннинг (`df template export` / `inbox import`):** добавлены `-SigningKeyPath` / `-Signer` при упаковке `.zip` и `-PublicKeyPath` / `-ExpectedKeyFingerprint` / `-RequirePinnedKey` при импорте в Эталон поверх `StudioSigning.psm1` (ECDSA P-256).
- **Control Center (`mission-control.mjs`, `queue-workbenches.mjs`), KB `project-map` и LPT-расписание `quality-gate.ps1`:** исправлена проверка `kb_root` (`knowledge/catalog.json` + `rules/policy-lock.json` вместо несуществующего `knowledge-base.json`), добавлена телеметрия `templateInbox` + алерт `TEMPLATE_INBOX_PENDING`, **31** параллельный сьют переупорядочен по LPT (slowest-first), и обновлена `knowledge/records/project-map.md`.

## 1.0.0-v3.20 — 2026-12-06

### Upstream Template Feedback Loop (`df template`) и релиз `1.0.0-v3.20` (`T-266`)
- **Паспорт происхождения и детектор дрейфа (`TemplateFeedback.psm1`, `spec/template-feedback.md`, `config/template-feedback.json`):** добавлены `df template clone`, `df template stamp` и `df template diff` с автоматической прошивкой `.df-template-origin.json` (также при `df new`), отделяющей слой Эталона от кода прикладного продукта на любом диске и ПК.
- **Локальная фиксация, санитарный барьер и гибридная доставка:** `df template capture` ведёт журнал `TEMPLATE-IMPROVEMENTS.md` и очередь `data/template-feedback/outbox/<id>.json` с 3-уровневым очищенным unified diff и fail-closed блокировкой секретов, путей хоста, личных email и кода вне управляемого слоя; поддержаны прямая доставка `df template push` и офлайн-пакеты `.zip` + `.sha256.json` (`df template export` -> `df template inbox import` с zip-slip/zip-bomb защитой).
- **Триаж входящих наработок и диагностика (`df doctor`):** в Эталоне реализован контур `df template inbox list|show|validate|accept|reject` (генерация `task-brief.md` без обхода PR/CI), неблокирующий блок `templateFeedback` в `df doctor`, обновлены `17` CLI-команд в `df help`, `config/capability-map.json`, RU/EN руководства и regression-сьют `tests/df-template-feedback-regressions.ps1` (**31** параллельный сьют CI).

## 1.0.0-v3.19 — 2026-12-06

### Волны премиум-укрепления (P0/P1/P2), синхронный канон `RULES 0.5.1` и релиз `1.0.0-v3.19` (`T-254`..`T-265`)
- **Безопасность, CI и `DF Control Center` (`T-254`, `T-255`, `T-257`):** усилены launch/security-контуры `control-center/` (XSS-экранирование, `zod`-валидация входных схем, fail-closed `kbRoot`, `fileURLToPath`, single-flight/TTL-кэш) с обязательным CI-шагом `npm ci && npm run build && npm test`; fail-closed проверка `.githooks/*` и `scripts/github/verify-settings.ps1`; диагностика `BaseRef` и `df doctor -Release` (`nodeRuntime`).
- **`df-mcp`, Dual-KB 2.0 Schema 2 и гигиена карточек (`T-256`, `T-258`, `T-259`, `T-260`, `T-263`):** добавлен `df kb inbox list|show|validate|reject`, усилена фильтрация Schema 2 в `df-mcp` и `KbIndex.psm1`, синхронизирован `df backup run -IncludeInbox`, вычищены все устаревшие слитые карточки `in_progress` через `df task audit` (`staleCount: 0`), удалены жёстко зашитые ссылки `T-013` с переводом hooks на `config/worktree-quarantine.json` и манифестную проверку настроек GitHub (`verifiedAt: 2026-12-06`).
- **Пиннинг подписей, стабильность `Project Viewer`, полная RU/EN документация и `RULES 0.5.1` (`T-261`, `T-262`, `T-264`, `T-265`):** добавлен `-RequirePinnedKey` для clean-room handover, устранены гонки `Project Viewer`, выпущены `control-center/README.md` (с `[OWNER-GATE]` `A4` исключением Правила 15) и `docs/QUICK-START-AGENT.md`, приведены в паритет `df help`, `docs/local-knowledge.md`, `spec/ТЗ.md` и `spec/СОСТОЯНИЕ.md`; канон `RULES 0.5.1` синхронно опубликован в `KB` и `V2` (`rulesFiles: 8`, `policyDrift: false`, карта покрытия вынесена в `docs/rules-coverage.md`), включена защита тегов `refs/tags/v*` и синхронизирована версия `1.0.0-v3.19`.

## 1.0.0-v3.18 — 2026-12-06

### Усиление доказательности, Clean-Room Handover, Control Center, E2E Lite и Dual-KB Schema-2 (`T-239`..`T-253`)
- **Clean-room сдача, Zero Claims v2 и пиннинг ключей (`T-242`, `T-246`):** исключена само-подпись `G9`/`G10` при экспорте (`PENDING` до отдельного владельческого утверждения), усилен `VerifyClaims` schema 2, реализована чистая сборка из Git commit SHA (`--no-replace-objects`), контракты `CodeTransfer|SaaS`, потоковый SHA-256 + ZIP64/EOCD bounds-check, публикация через staging и `-ExpectedKeyFingerprint` / `-RequirePinnedKey`.
- **Верификация SpecConverge, Test-Oracle, OpenAPI и signed lifecycle (`T-247`):** диск/SHA доказательность `SpecConverge` (`EVIDENCE_PENDING` -> `partial`, без ложного `stale`), поддержка Dart/`NOT_COVERED` в `Invoke-DfTestOracleAudit`, структурный OpenAPI YAML разбор и разделение `transitionEligible` vs криптографического `authorized`.
- **MCP, фабрика проектов и аудит цепочки поставок (`T-243`, `T-244`, `T-245`):** разделены измерения `DepsAudit` (`NOT_COVERED` на проектах без поддерживаемых стеков) и SPDX-guard в SBOM; в `df-mcp` усилены NDA-ограничения и server-side session binding; шаблоны `df new` очищены до честных `NOT_RUN`/`DRAFT` состояний с per-stack контрактами и lockfile-bootstrap CI.
- **Отказоустойчивость профиля, GitHub CLI, гигиена gate, Viewer и БЗ (`T-239`..`T-241`, `T-248`..`T-250`):** добавлен FAQ по `df doctor`, golden-фикстура `Lite`, изоляция temp и config-карантин `config/worktree-quarantine.json`, транзакционный `StudioProfile`, mock-`gh` регрессии `tests/github-merge-regressions.ps1`, структурированный таймаут `df doctor -Release -Json` (`DF_SUBPROCESS_TIMEOUT`), калибровка прогноза и `port lock` просмотрщика, union RRF и schema-2 restore drill в БЗ.
- **Black-box E2E Lite, Quickstart Lite, DF Control Center и совместимость Dual-KB Schema 2 (`T-251`, `T-253`, `T-252`):** добавлен сквозной black-box сьют `tests/df-e2e-blackbox-regressions.ps1` (loopback HTTP `200`/`404`/p95 + `node .ts` + распакованный clean-room ZIP), RU/EN Quickstart `Lite`, панель **DF Control Center v1.0.0** (`T-253`), поддержка коллекционной общей БЗ Schema 2 (`hasExplicitRecordAcl`), `.github/CODEOWNERS`, `CONTRIBUTING.md`, синхронизация версии `1.0.0-v3.18` и **30** параллельных CI-сьютов.

## 1.0.0-v3.17 — 2026-12-04

### Безопасный оркестрационный Слой A, клиентский контур G9/G10, SARIF L2 и гигиена (`T-232`..`T-237`)
- **Контракты и TaskPacket v3 (`T-232`):** добавлены строгие JSON-схемы `contracts/orch.{task,result,evidence,review}.v1.schema.json` (`additionalProperties=false`, запрет self-review), расширен `Get-DfTaskPacket` (`deny_set` защиты trust-handoff `.claude`/`.vscode`/`.githooks`/`.github/workflows`/`core.fsmonitor`/`.venv` и анти-MALFEX, A3 envelope-контекст, `-IncludeManualRelay`), добавлены `Get-DfReviewIndependenceScore` и `AGENTS-HEADLESS.md` (`df agents sync -IncludeHeadless`).
- **Реестр возможностей, MCP pin и no-App safeguards (`T-233`):** добавлен `config/agent-capabilities.json`, `Get-DfCapabilityRegistry`, `Resolve-DfAdapterRoute` (`SKIPPED -> NOT_ROUTABLE`), `Test-DfHighTrustChange`, `Test-DfGateChecksAggregate`, SHA-256 пиннинг каталога инструментов `df-mcp` (`Get-McpToolCatalogPin`/`Test-McpToolCatalogPin`) и guard `checks_json` в `verify-pr-merge-result.ps1`.
- **Test-Oracle AST/weak-check, Anti-Thrash, Red-First, SARIF L2 и S2-AUTO breaker (`T-234`):** усилен `Invoke-DfTestOracleAudit` (AST-проверка PowerShell и детектор `ORACLE_WEAK_ASSERTION`), добавлены `Test-DfAntiThrash` (`error_fingerprint` / `A->B->A`), `Test-DfRedFirstEvidence` (`base_red -> fix_green -> merge_result_green`), экспорт `ConvertTo-DfSarifReport` (`df deps audit -SarifOutPath`), `Test-DfS2AutoBreaker` по ADR-02 (автопроход только для чистого `Lite/C1`) и `New-DfContextBudgetManifest` (`orch.ctxpack.v1`, `df spec context-pack`).
- **Опциональный контур заказчика, `G7 != G9 != G10` и гигиена стеков (`T-235`):** добавлен `-ClientContour` (ADR-04) в `df new` / `df handover` с раздельными `G9-RELEASE-AUTH.md` и digest-привязанным `G10-ACCEPTANCE-ACT.md`, `Test-DfDeliveryClaimsGuard` (`df handover -VerifyClaims`) и профиль гигиены `windowsEnvHygiene`/`unsupportedTargets` (`BLOCKED_ON_WINDOWS`) в `config/project-profiles.json`.
- **OAR-метрики, коридор ревьюверов и Viewer UI (`T-236`):** добавлены `Get-ProjectGovernanceMetrics` (`OAR <= 8m` target / `> 20m` alert, `CALIBRATING (n < 15)`, двусторонний коридор `60-85%`, `pass^k`), приоритизация Exception Queue с `why`-обоснованием, `Dry-Run / Preview` clarity и `dir="ltr"` bidi-изоляция в `ar` RTL (`87` ключей × `10` локалей = `870` строк).
- **Гигиена и золотой набор спеки (`T-237`):** исправлена рассинхронизация БЗ в `README.md` (`26/9`), добавлены `config/capability-map.json` (с уточнением `P1–P12` как `specification workflows`), диагностика `DF_ADMIN_ROOT_NOT_WORKTREE`, индекс задач `tasks/INDEX.md` (`df task index`), документация `.index/` и golden-фикстуры `tests/fixtures/spec-golden/`. Расширения `v2.0` (`ARBITER` / `Studio Dispatch`) остаются `DRAFT / NOT READY`.

## 1.0.0-v3.16 — 2026-12-04

### Портфельный SDD-дашборд в просмотрщике (`GET /project-sdd`), запись БЗ V3.15 и релиз `1.0.0-v3.16` (`T-231`)
- **SDD-дашборд проекта (`scripts/project-viewer.ps1`, `scripts/project-viewer.html`):** добавлен защищённый эндпоинт `GET /project-sdd?project=<id>` (агрегация `Lifecycle`, `SpecConverge`, `Intake`, `Contract`, `Oracle` по каждому проекту реестра без утечек путей хоста) и панель `#project-sdd-section` чистым DOM; словарь Правила 15 расширен с `78` до **84** ключей по всем `10` локалям (`840` строк).
- **Локальная БЗ (`knowledge/records/v315-intake-contract-and-gherkin-scaffold.md`):** принята 26-я запись с уроками V3.15 (`df gate -Intake|-Contract`, `df spec scaffold-tests`, Oracle-безопасные `TODO`-тесты и полные шаблоны GitHub/C4).
- **Релиз `1.0.0-v3.16`:** обновлены CLI/MCP, двуязычные руководства, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и регрессии просмотрщика и CLI.

## 1.0.0-v3.15 — 2026-12-04

### Полное закрытие карты A→M: Intake/Discovery & OpenAPI Contract гейты, GitHub/C4 скаффолд и генератор тестов из Gherkin (`T-230`)
- **Контур Intake & Contract (`SpecEngine.psm1`):** добавлены `Invoke-DfIntakeAudit` (`df gate -Intake` / MCP `intake_audit` — проверка разделения Факт/Интерпретация/Догадка, чеклиста ловушек `B01–B12`, открытых `BLOCKER`-вопросов, `ASM-` `verify_by` и доменного глоссария) и `Invoke-DfContractAudit` (`df gate -Contract` / MCP `contract_audit` — валидация OpenAPI 3.x, `info`, операций, RFC 9457 `ProblemDetails`, внутренних `$ref` и секретов).
- **Генератор тестов из Gherkin (`New-DfGherkinTestScaffold`):** добавлена команда `df spec` (`lint`, `converge`, `scaffold-tests -Stack ts-web|go-service|py-api [-DryRun] [-Force]`) и MCP #30 `spec_scaffold_tests_preview`, генерирующие Oracle-безопасные стартовые тесты с привязкой к `@FR-XXX` без `skip` и тавтологий.
- **Полный каркас репозитория и C4 (`ProjectFactory.psm1`):** `df new` дополнен `intake/questions.md`, `spec/glossary.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/ISSUE_TEMPLATE/{feature,bug,change-request}.md`, `CONTRIBUTING.md`, `SECURITY.md` и (`Full`) `docs/arch/c4.md`.
- **CLI, MCP и документация:** версия синхронизирована до `1.0.0-v3.15`, число команд CLI расширено до `16`, число инструментов `df-mcp` — до `30`, обновлены руководства Правила 16, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и регрессионные тесты.

## 1.0.0-v3.14.1 — 2026-12-04

### Исправления по итогам dogfooding (`T-228`), сквозной пилот `pilot-orders-v314` и пополнение Dual-KB (`25/8`)
- **Dogfooding-фиксы `SpecConverge` и `StudioBackup` (`T-228`, PR #215):** в `scripts/lib/SpecEngine.psm1` исключён само-дифф `plan/traceability.csv` при фиксации реального `ev_sha` отдельным коммитом (с сохранением `EV_SHA_DRIFT` и `SPEC_CHANGED_SINCE_EV`); в `scripts/lib/StudioBackup.psm1` директория `temp` добавлена в список пропускаемых при full-root бэкапах; в локальную БЗ принята запись `v314-lifecycle-and-dogfooding-lessons` (`25/25` accepted).
- **Общая БЗ (`Knowledge_Base` PR #44):** промоушен и приёмка 8-й записи `v314-lifecycle-and-dogfooding-lessons` через `df kb promote -> kb_inbox.py accept`, расширение eval-набора до `51` запроса (`recallAtK=1.0`, `mrr=0.902`).
- **Сквозной пилот и Clean-Room приёмка:** эталонный проект `pilot-orders-v314` проведён через все три гейта человека (`G4 -> Merge -> G6 -> HANDED_OVER`) с экспортом и независимой проверкой ECDSA P-256 подписанного Clean-Room пакета сдачи.
- **Патч-релиз `1.0.0-v3.14.1` (`T-229`):** синхронизированы версия CLI/MCP-сервера, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и регрессии `tests/df-cli-regressions.ps1`.

## 1.0.0-v3.14 — 2026-12-04

### Полный сквозной SDLC-контур автоматизации, SDD/EARS, Multi-AI safety (`P1–P12`), DORA-2025/2026+AI и Clean-Room Handover (`T-222`..`T-227`)
- **Spec & Lifecycle Engine и фикс 0-байтных файлов в бэкапах (`T-222`, PR #209):** добавлен модуль `scripts/lib/SpecEngine.psm1` (машина состояний `PRE_INTAKE`..`RETIRED` с ровно `3` человеческими гейтами `G4`/`Merge`/`G6` и валидацией `humanOverrides`, линтер SDD/EARS/MoSCoW+RFC2119/smells/структурированный `N/A`/Gherkin `@ID` с порогом >= 30% negative/edge, `ASM-` `verify_by`, `plan/traceability.csv` + `STALE` инвалидация по SHA), исправлен `[AllowEmptyCollection()]` для `0`-байтных файлов в `StudioBackup.psm1`, добавлены `df gate -Spec|-SpecConverge|-Lifecycle` и MCP-инструменты #21–#23 (`spec_lint`, `spec_converge`, `lifecycle_status`).
- **Multi-AI оркестрация `P1–P12`, OWASP `ASI01–ASI10` и Test-Oracle античит (`T-223`, PR #210):** добавлен каталог `config/process-workflows.json` (12 модульных процессов `P1–P12`, роль-триада `Planner -> Generator -> Evaluator`, 8 контролей безопасности `CTRL-01..CTRL-08` с маппингом OWASP Agentic Top 10 `ASI01–ASI10`) и модуль `scripts/lib/StudioWorkflow.psm1` (`Get-DfTaskPacket`, `Invoke-DfTestOracleAudit`, `Get-DfAgenticSbom`), CLI `df task packet`, `df gate -Oracle|-AgenticSbom` и MCP-инструменты #24–#26 (`task_packet_preview`, `test_oracle_audit`, `agentic_sbom`).
- **Фабрика SDD Risk Profiles, Walking Skeleton, OpenAPI RFC 9457 и Nested `AGENTS.md` (`T-224`, PR #211):** `ProjectFactory.psm1` (`df new -RiskProfile Lite|Standard|Full` и MCP `project_scaffold_preview`) генерирует готовые SDD-артефакты (`spec/spec.md`, `plan/lifecycle-state.json`, `spec/acceptance/fr-001.feature`, `plan/traceability.csv`, `intake/`, `docs/constitution.md`, ADR-0001, OpenAPI 3.1 + RFC 9457, `runbooks/`, `design/ux-states.md`, Walking Skeleton CI и `## TaskPacket`), а `Invoke-DfAgentsSync` проверяет 200-строчный бюджет корневого `AGENTS.md` и обнаруживает вложенные `**/AGENTS.md`.
- **Risk-Weighted + PERT/RCF прогноз, DORA-2025/2026+AI и панель клиента (`T-225`, PR #212):** `ProjectForecast.psm1` расширен функциями `Get-ProjectRiskWeightedEstimate` (объём × риск × неопределённость + буфер + RCF + PERT P50/P85/P95) и `Get-ProjectDoraAiMetrics` (`deploymentReworkRatePct`, `verificationTaxRatio`, `oversizedPrCount`, `aiFirstPassCleanPct`); в `GET /studio` добавлен блок `automation`, в `scripts/project-viewer.html` устранены дубли `renderStudioPanel`, выведен клиентский дашборд чистым DOM и словарь Правила 15 расширен с `74` до **78** ключей по всем `10` локалям (`780` строк).
- **Auto UAT, Release Notes, Clean-Room Handover Verify, 0-byte fix и `RETIRED` (`T-226`, PR #213):** в `ProjectHandover.psm1` исправлен 0-байтный `[AllowEmptyCollection()]` в `Get-HandoverSha256Hex`/`Assert-HandoverNoSecrets`, реализованы `New-DfUatScript` (`UAT-SCRIPT.md` + `ACCEPTANCE-ACT.md`), `New-DfReleaseNotes` (`RELEASE-NOTES.md` по Conventional Commits), `Test-DfCleanRoomHandover` («Развернуть без нас»: проверка ZipSlip, исключённых файлов, SHA-256 манифеста, секретов, утечек путей хоста, SBOM, UAT, runbooks и ECDSA), `DeliveryMode` `CodeTransfer|SaaS`, 5-блочный `HANDOVER-DOSSIER.md` + Gate `G6`, `RETIRED-CHECKLIST.md`, опции `df handover` (вкл. `-VerifyArchive`) и MCP-инструмент #27 `handover_cleanroom_verify`.
- **Документация и релиз `1.0.0-v3.14` (`T-227`):** актуализированы RU/EN руководства Правила 16, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`, CLI, MCP-сервер и тесты до `1.0.0-v3.14`.

## 1.0.0-v3.13 — 2026-12-04

### Криптоподпись ECDSA P-256, офлайн multi-format KB ingest, полный i18n `/studio-kb` и общая БЗ (`T-218`..`T-221`)
- **Триаж общей БЗ и пополнение до 7 записей (`Knowledge_Base` PR #43):** в `KB/scripts/kb_inbox.py` добавлены команда `reject` (архив в `data/knowledge/inbox/rejected/` с sidecar `.decision.json`) и `--source` override; устаревший inbox разобран до `0` pending, выполнен сквозной `df kb promote -> kb_inbox.py accept` (`7` активных записей: добавлены `json-timestamp-string-preservation` и `agent-orchestration-archive`), eval-набор расширен до `48` запросов (`recallAtK=1.0`, `mrr=0.9115`), архивный worktree `temp/kb-inbox-triage` удалён.
- **Полный i18n просмотрщика, поиск `/studio-kb` и телеметрия бэкапов (`T-218`):** в `scripts/project-viewer.ps1` и `scripts/project-viewer.html` словарь Правила 15 расширен с `44` до `74` ключей по всем `10` локалям (`740` строк), добавлен защищённый endpoint `GET /studio-kb` с формой `#studio-kb-form`, исправлен счётчик `sharedInboxPending`, а в `GET /studio` добавлена телеметрия последних локальных бэкапов `backup`.
- **Подпись артефактов ECDSA P-256 (`T-219`):** добавлен модуль `scripts/lib/StudioSigning.psm1` (`New-DfSigningKeyPair`, `New-DfArtifactSignature`, `Test-DfArtifactSignature`, постоянное сравнение fingerprint через `FixedTimeEquals` и запрет генерации ключей внутри репозитория `SIGNING_KEY_INSIDE_REPO`); интеграция с `df handover`, `df backup run|verify`, подкоманды `df backup keygen|sign|verify-sig` и MCP-инструмент #19 `artifact_verify_signature`.
- **Безопасный локальный ingest БЗ и `df pr safeguards` (`T-220`):** добавлен модуль `scripts/lib/KbIngest.psm1` (Tier A текст/код/конфиги/HTML-strip, Tier B `.docx` с защитой от zip-bomb и XXE `DtdProcessing=Prohibit` и `.pdf` с отказом на `/JavaScript|/JS|/OpenAction|/AA|/Launch`, fail-closed `Tier C/D` без OCR, секрет-скан и запись KB2 draft без путей хоста), CLI `df kb capabilities|ingest` и `df pr safeguards`, MCP #20 `kb_ingest_capabilities` и актуализация `docs/roadmap.md`.
- **Документация и релиз `1.0.0-v3.13` (`T-221`):** обновлены RU/EN руководства Правила 16, `spec/ТЗ.md`, `spec/СОСТОЯНИЕ.md`, `docs/handoff.md`, `README.md`, CLI, MCP-сервер и тесты до `1.0.0-v3.13`.

## 1.0.0-v3.12 — 2026-12-04

### Поставка с SBOM, 9 стеков, READY-спецификация, Studio-панель просмотрщика и общая БЗ (`T-213`..`T-217`)
- **Оптимизация и триаж общей БЗ (`Knowledge_Base` PR #42):** в `scripts/kb_lite.py` перенесена `snapshot_meta`-оптимизация из экспериментального worktree; добавлен `scripts/kb_inbox.py` (`list`/`validate`/`accept`) для безопасного приёма предложений `df kb promote` в Schema 1 с архивированием в `processed/` и интеграцией в CI `knowledge-quality.yml`.
- **Handover + CycloneDX 1.5 SBOM и MCP v2 (`T-213`):** `Export-DfHandoverPack` (`df handover`) встраивает детерминированный `sbom.cdx.json` в архив/каталог сдачи и фиксирует `sbomFile`/`sbomSha256`/`sbomComponentCount` в `HANDOVER-MANIFEST.json` (`-SkipSbom` опционально); `df-mcp` расширен с 16 до **18** инструментов (`deps_sbom`, `kb_promote_preview`).
- **Стеки `py-data`, `db-stack`, `baseSync` и федеративный `df kb doctor` (`T-214`):** фабрика `df new` и `DepsAudit.psm1` расширены с 7 до **9** профилей (композитные `pyproject.toml`, `src/pipeline.py`, pinned `compose.data.yaml`, `migrations/001_init.sql`, проверка `DEPS_DB_FLOATING_IMAGE` и `pkg:oci/` SBOM); добавлены `df task sync` / `checks.baseSync` в `df doctor -Deep`/`-Release` и раздел `result.federation` в `df kb doctor`.
- **Архивация `T-013` и перевод ядра V3 в `READY` (`T-215`):** исследование `T-013` синтезировано в каноническую запись БЗ `agent-orchestration-archive` (**24** `accepted` записи в `knowledge/catalog.json`), `spec/ТЗ.md` (`1.0.0-ready-v3`), `spec/portfolio-kb-agent-workflow.md`, `spec/СОСТОЯНИЕ.md` и `docs/roadmap.md` переведены в `READY` для ядра V3/Dual-KB 2.0 (расширения `v2.0` честно оставлены `DRAFT / NOT READY`), а `.worktrees/T-013` выведен из работы.
- **Панель Studio OS в просмотрщике (`T-216`):** добавлен защищённый endpoint `GET /studio` в `scripts/project-viewer.ps1` и панель `<section id="studio-section">` («Знания и цепочка поставок») в `scripts/project-viewer.html`; словарь Rule 15 расширен с 38 до **44** ключей по всем 10 локалям (`440` строк).
- **Документация и релиз `1.0.0-v3.12` (`T-217`):** обновлены RU/EN руководства Правила 16 и синхронизирована версия `1.0.0-v3.12` во всех манифестах, CLI, MCP-сервере и тестах.

## 1.0.0-v3.11 — 2026-12-04

### Федерация общей БЗ, профили Rust/.NET, оффлайн CycloneDX 1.5 SBOM и зачистка долга (`T-208`..`T-212`)
- **Micro-fixes и гигиена (`T-208`):** `Resolve-Path -LiteralPath`, `git show -s ... --`, строгая сверка single-origin `-RemoteUrl` в pre-push, корректное подавление inferred action для `completed` задач и расчёт серверной `weightedProgress.localDate` в `project-viewer.ps1`, плюс очистка 23 устаревших PR и worktrees с публикацией релиза `v1.0.0-v3.10`.
- **Обновление общей БЗ и федеративный поиск (`T-209`, Shared KB PR #41):** портфельная БЗ пополнена каноническими записями V3 (`records: 5`, `42` eval-запроса, `recallAtK=1.0`, `mrr=0.9246`); в `KbIndex.psm1`, `df kb` и `df-mcp` (`kb_recall` `includeShared`) добавлены `Search-KbFederated` (изолированный локальный `.index/shared-*.sqlite`, Schema 1/2 ACL, `KB_SHARED_UNAVAILABLE`) и `Invoke-KbPromoteProposal` (`df kb promote`).
- **Стеки `rust-service`, `dotnet-api` и оффлайн SBOM (`T-210`):** каталог `config/project-profiles.json` и `ProjectFactory.psm1` расширены с 5 до 7 стеков; `DepsAudit.psm1` проверяет `Cargo.lock`/wildcard/`git` и `packages.lock.json`/`<RestorePackagesWithLockFile>`; `New-DfSbom` (`df deps sbom`) формирует детерминированный CycloneDX 1.5 JSON SBOM с PURL и SHA-256 по всем 7 стекам.
- **Документация, спецификация и БЗ (`T-211`):** актуализированы RU/EN руководства Правила 16, `docs/local-knowledge.md`, `docs/roadmap.md`, `spec/СОСТОЯНИЕ.md` и локальные записи БЗ (`project-map`, `local-first`).
- **Релизный срез `1.0.0-v3.11` (`T-212`):** версия CLI, MCP-сервера, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и CLI-регрессий синхронизирована на `1.0.0-v3.11`.

## 1.0.0-v3.10 — 2026-12-04

### Hardening ядра CLI, MCP, KB2, Handover, Backup, Factory, Velocity и CI (`T-199`..`T-204`)
- `df-mcp` (`scripts/lib/DfMcp.psm1`, `scripts/df-mcp.ps1`, `scripts/df.ps1`): усилена изоляция подпроцессов, Fail-Closed валидация параметров и обработка граничных ошибок MCP/CLI (`T-199`).
- `ProjectVelocity.psm1`, `StudioProfile.psm1`, `ProjectHandover.psm1`, `StudioBackup.psm1`: асинхронный I/O для git, UTF-16/lossy & TOCTOU-защита сдачи, защита от zip-bomb / ADS / sidecar при проверке бэкапов (`T-200`), UTC/DST-безопасный расчёт `series.hourly`, точный diff и ограниченный кэш (`T-204`).
- `ProjectFactory.psm1` и `DepsAudit.psm1`: зафиксирована версия `uv=0.6.14`, обновлены CI/шаблоны профилей, усилены проверки `.npmrc`/`pyproject.toml`/`go.mod`/`pubspec.yaml`/`Dockerfile` (`T-201`).
- `KbIndex.psm1`: сохранение Schema 1 в `Invoke-KbAcceptDraft`, пре-валидация `-Supersedes`, атомарная запись `catalog.json`, восстановление исторических срезов `-AsOf`, жёсткий потолок `MaxOutputBytes`, очистка WAL и `sqlite3_close_v2` (`T-202`).
- `verify-task-scope.ps1`, `verify-push-size.ps1`, `scripts/df.ps1`, `.github/workflows/quality-gate.yml`, `scripts/quality-gate.ps1`, `scripts/scan-git-objects.ps1`: `--no-replace-objects`, multi-commit squash cleanup в `df task gc`, tracked/staged push-size gate и `node --check` для JS в viewer CI, динамический glob `config/**/*.json` (`T-203`).

### UI/A11y/RTL/i18n и гигиена документации (`T-205`, `T-206`, `T-207`)
- `scripts/project-viewer.html` и `scripts/project-viewer.ps1`: контраст `--vel-heat-ink` >= `4.5:1` WCAG AA, LTR-полоса графиков в RTL и `<bdi>`, интерактивные `role="group"`/`role="button"`/`aria-pressed`, локализация `uiLocale()` across 38 keys × 10 locales = 380 strings, `CryptographicOperations::FixedTimeEquals` token guard и запрет UNC/`not local drive` в `entry.roots` (`T-205`).
- Синхронизированы все 21 ранее влитые карточки V3 (`done`), обновлены записи БЗ Schema 1 (`project-map`, `local-first`) и документация V3 (`T-206`).
- В `df doctor -Release` проверка `guidesParity` расширена контролем разделов `## 1.`..`## 7.` Правила 16 для обоих руководств RU и EN (`T-207`).
- Версия CLI, MCP-сервера, `README.md`, `docs/handoff.md` и `spec/СОСТОЯНИЕ.md` синхронизирована на релизный срез `1.0.0-v3.10`.

## 1.0.0-v3.9 — 2026-12-03

### Цепочка поставок `df deps` и бэкапы `df backup` (`T-195`)
- В `scripts/lib/DepsAudit.psm1` при тире `C3` отсутствие lockfile (`DEPS_TS_LOCKFILE_MISSING`, `DEPS_PY_LOCKFILE_MISSING`, `DEPS_GO_SUM_MISSING`, `DEPS_FLUTTER_LOCKFILE_MISSING`) повышено до `error`, плавающие диапазоны `^`/`~` в `package.json` фиксируются как `DEPS_TS_FLOATING_RANGE`, а отсутствие `.dockerignore` при наличии `Dockerfile` фиксируется как `DEPS_DOCKER_IGNORE_MISSING`.
- В `scripts/lib/StudioBackup.psm1` исключены `node_modules`, `.venv`, `__pycache__`, `.vs` и keystore/credential-файлы `.p12`, `.pfx`, `.jks`, `.kdbx` (покрыто в `tests/df-deps-regressions.ps1` и `tests/df-backup-regressions.ps1`).

### Оптимизация планирования `quality-gate` (`T-196`)
- В `scripts/quality-gate.ps1` все 28 параллельных регрессионных наборов упорядочены по алгоритму Longest-Processing-Time-First (LPT) для снижения хвостовой задержки при `MaxParallel=4`, сократив hosted CI до `~4m33s–4m35s` (эталон SHA-256 обновлён в `tests/quality-gate-regressions.ps1`).

### Control Plane `df-mcp` на 16 инструментов (`T-197`, `T-198`)
- В `scripts/lib/DfMcp.psm1` выделен общий subprocess helper `Invoke-McpDfJson` и добавлены инструменты #15 и #16: `task_gc_preview` и `agents_sync_preview` в zero-write режиме `DryRun` (проверено в `tests/df-mcp-regressions.ps1` и `tests/df-cli-regressions.ps1`).
- Версия CLI, MCP-сервера, `README.md`, `docs/handoff.md` и `spec/СОСТОЯНИЕ.md` синхронизирована на релизный срез `1.0.0-v3.9`.

## 1.0.0-v3.8 — 2026-12-03

### Качество шаблонов фабрики `df new` и сдача `df handover` (`T-191`, `T-192`)
- В `scripts/lib/ProjectFactory.psm1` добавлены стартовые unit-тесты для всех прикладных стеков (`tests/index.test.ts`, `tests/test_app.py`, `cmd/server/main_test.go`, `test/main_test.dart`) и единый `.dockerignore`.
- В `scripts/lib/ProjectHandover.psm1` исключён каталог `.vs/` и расширены паттерны сканера секретов (`npm_`, `AIza`, `xox[baprs]-`, `[sr]k_live_`), с покрытием в `tests/df-handover-regressions.ps1`.

### Control Plane `df-mcp` на 14 инструментов (`T-193`, `T-194`)
- В `scripts/lib/DfMcp.psm1` подключён `ProjectFactory.psm1` и добавлены инструменты #13 и #14: `profiles_catalog` и `project_scaffold_preview` (валидированы в `tests/df-mcp-regressions.ps1` и `tests/df-cli-regressions.ps1`).
- Версия CLI, MCP-сервера, `README.md`, `docs/handoff.md` и `spec/СОСТОЯНИЕ.md` синхронизирована на релизный срез `1.0.0-v3.8`.

## 1.0.0-v3.7 — 2026-12-03

### Производительность `quality-gate` и нативный `Reflection.Emit` P/Invoke (`T-186`, `T-187`)
- В `tests/git-object-secret-scan-regressions.ps1` фикстуры `Enable-AutoGcFixture` переведены на детерминированный триггер бакета `17/` (`New-AutoGcTriggerBlobSet`, `gc.auto=1`) без потери покрытия (32/32 теста), а в `df task new` добавлена автоматическая установка `core.autocrlf=false`.
- В `scripts/kb.ps1` и `scripts/ide-cache.ps1` компиляция Roslyn `Add-Type` заменена на `Reflection.Emit` (`DefinePInvokeMethod`), сократив `tests/kb-regressions.ps1` на **~40%** (`212.5s` → `127.65s`), полный `git push` до `~4 мин` и hosted CI до `4m37s–5m35s` (более чем **2.5x** ускорение с исходных `14m44s`).

### Полная 10-язычная локализация UI и RTL (`T-188`)
- В `scripts/project-viewer.html` активированы все **10** утверждённых локалей Правила 15 (`ru`, `en`, `zh-Hans`, `hi`, `es`, `ar` RTL, `fr`, `bn`, `pt-BR`, `de`; `29` ключей × `10` языков = `290` переведённых строк) и CSS-правила `html[dir="rtl"]` с сохранением строгого CSP.

### Control Plane `df-mcp` на 12 инструментов и быстрый `df gate -Quick` (`T-189`, `T-190`)
- В `scripts/lib/DfMcp.psm1` добавлены инструменты `doctor_report` (`mode`: `standard|deep|release`) и `backup_verify` (`archivePath` с проверкой `.sha256.json` и ZipSlip).
- Команда `df gate -Quick` (`scripts/df.ps1`) ускорена до считанных секунд за счёт проверки AST всех файлов PowerShell (`scripts/`, `tests/`), валидации JSON-манифестов (`config/`, `rules/policy-lock.json`, `knowledge/catalog.json`), `kb check` и живой самопроверки `df mcp smoke`.

## 1.0.0-v3.6 — 2026-12-03

### Studio OS V3 CLI и Control Plane (`T-172`..`T-185`)
- Реализован единый портативный CLI `scripts/df.ps1` (`scripts/df.cmd`, версия `1.0.0-v3.6`) с **15** командами (`help`, `version`, `doctor`, `task`, `kb`, `gate`, `pr`, `viewer`, `mcp`, `agents`, `new`, `handover`, `backup`, `deps`, `profile`) и унифицированным JSON-выводом `-Json`.
- Добавлена диагностика `df doctor -Deep` (7 подсистем: `runtime`, `worktreeAudit`, `kbDoctor`, `kbCheck`, `mcpSmoke`, `depsAudit`, `agentsSync`) и релизный контроль `df doctor -Release` (11 fail-closed проверок, включая `versionParity`, `changelogEntry`, `guidesParity`, `kbReleaseReady`).
- Добавлена безопасная очистка задач `df task gc [-IncludeMergedWorktrees] [-DryRun]` с проверкой squash-эквивалентов через `git cherry`, защитой активных/нечистых worktrees и карантина (`config/worktree-quarantine.json`).
- Развёрнут локальный stdio JSON-RPC 2.0 MCP-сервер `df-mcp` (`scripts/df-mcp.ps1` + `scripts/lib/DfMcp.psm1`, версия `1.0.0-v3.6`) с **10** инструментами (`project_brief`, `kb_recall`, `kb_graph`, `kb_capture_draft`, `task_get_context`, `gate_run`, `task_list`, `deps_audit`, `profile_list`, `handover_preview`) и живой самопроверкой `df mcp smoke -Json`.
- Добавлен генератор тонких ИИ-адаптеров `df agents sync` (`CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/00-core.mdc`) с привязкой к `rules/policy-lock.json`.

### Dual-KB 2.0 и управление базой знаний (`T-173`, `T-179`)
- Добавлен движок `Dual-KB 2.0` (`scripts/lib/KbIndex.psm1`) на базе встроенного `winsqlite3.dll` (FTS5, темпоральные срезы `AsOf`, 2-hop граф связей, `Mental Models` с `derivedFrom`, `accept` и межпроектная ACL-изоляция).
- Все **23** локальные записи в `knowledge/catalog.json` переведены из `draft` в статус `accepted` с content-bound полями `review`.

### Фабрика проектов, сдача, бэкапы, цепочка поставок и профили (`T-175`..`T-178`)
- Добавлена фабрика изолированных полиглот-репозиториев `df new` (`5` стековых профилей `ts-web`, `py-api`, `go-service`, `flutter-app`, `docker-infra`; тиры качества `C1/C2/C3`; уровни NDA; `mise.toml` и `.devcontainer`).
- Добавлены санитизированный экспорт клиентской сдачи `df handover`, верифицированное резервное копирование Control Plane `df backup run|verify`, оффлайн-аудит зависимостей `df deps audit` и локальный vault профилей `df profile`.

### Панель мониторинга, темп и Quality Gate (`T-167`, `T-180`, `T-181`, `T-182`)
- В `project-viewer` реализованы **18** цветовых схем WCAG 2.2 AA, RU/EN локализация по Правилу 15, модуль **Worklog & Velocity (`VEL-01`)**, а также двуязычные руководства `docs/studio-v3-guide.ru.md` и `docs/studio-v3-guide.en.md` по Правилу 16.
- Исправлен асинхронный pipe deadlock и диапазон одиночных push в `scripts/verify-push-size.ps1` (`T-180`).
- В `scripts/quality-gate.ps1` подключены все **29** регрессионных наборов (`Invoke-RegressionSuitePool` с `MaxParallel = 4`), охвачен синтаксический контроль модулей `.psm1` и добавлена защита от неподключённых тестов (`T-181`/`T-182`).

### Инфраструктурное укрепление V2 до 1.0.0-v3.6
- Защищены проверка `TempRoot`, очистка унаследованных переменных `GIT_*`, исключение scratch-каталогов `.work/` и `.manus/`, единый runtime-allowlist `config/runtime-support.json`, fail-closed `pre-push` scope guard с Unicode/CP866 проверкой и проверки метаданных KB CLI (`tasks/T-008-audit-remediation.md`).

## 2.0.0-development — 2026-11-14
- Создан чистый каркас V2 без переноса файлов и Git-истории прежнего эталона.
- Добавлены GitHub rules, read-only settings verifier, CI quality gate, pre-push hook и документация рабочего процесса.
- Спецификация продукта оставлена в статусе DRAFT до детализации и проверки критериев.
