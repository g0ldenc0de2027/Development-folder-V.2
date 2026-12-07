# ARBITER / Studio Dispatch v2.0 — Мастер-спецификация лучших инженерных практик, аудит GitHub-доноров и план внедрения (`T-275..T-284`)

- **Дата среза:** 2026-12-07
- **Базовый коммит `main`:** `d85cff219e28148dafffa80efeb7293388894094` (Development Folder V2 / Studio OS V3 `1.0.0-v3.22`)
- **Статус документа:** Архитектурный стандарт и дорожная карта внедрения `DRAFT` (каждая последующая задача `T-276..T-284` переходит в `READY` после прохождения собственного Go/No-Go гейта)
- **Источники синтеза:** архив исследований мультиагентной работы (`DeepSeek v1.0`, `WorkBuddy ORCHESTRA v3.0`, `Qoder v2.0`, `Manus R3`, `GitHub Copilot R3`, `Kiro`, `ZCode GLM-5.3 v2.0`, `MiMo v2`, `Gemini-4-Hydrogen`, `Kimi Work`, `Ручной пилот OpenAI Codex v1.0`, `Universal AI Module 30 Protocols & 50 GitHub Projects`) + живая верификация GitHub-лидеров от 2026-12-07 через `gh api`.

---

## 1. Базовая точка в репозитории (уже реализовано до `T-275`)

До создания этого документа в `main` уже введены и проверены:
- **`T-271` (Фаза A):** ядро `orchestrator/` (`Node.js 24 ESM + node:sqlite WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`), таблицы `coordinator_leases`, `waves`, `tasks`, `assignments`, `runs`, `model_telemetry_stats`, `reviews`, `events` (SHA-256 hash-chain), `bus_messages`, `merge_train`, 5 хаос-тестов и CLI `df orch`.
- **`T-272` — `T-274`:** обновлённый `DF Control Center` со встроенным парком из **21** ИИ (`3` Главных ИИ + `18` Рабочих, включая `Muse Wonder Full (Max)` и `Ergo (Amazon)`), выбором моделей, каналами `IDE/API/CLI`, режимом `Lead Write-Capable`, живыми индикаторами `🟢/🔴`, мостом к телеметрии ARBITER и автономным `node:sqlite`-фикстурным тестированием.
- **Слой A (`contracts/`, `StudioWorkflow.psm1`, `SpecEngine.psm1`, `ProjectFactory.psm1`, `ProjectHandover.psm1`):** JSON-схемы `orch.{task,result,evidence,review}.v1.schema.json`, 30 инструментов `df-mcp`, Dual-KB 2.0, `df gate` и `quality-gate.ps1`.

**Что остаётся закрыть в `T-276..T-284`:** транзакционные permits и бюджетный инвариант, Windows-изоляцию процессов и pull-only Git topology, реальные протокольные адаптеры (`ACP`, `MCP v2`, `A2A`, HTTP/WS API) с хостовым брокером секретов, компилятор контекста + параллельный DAG + `CR-Engine`, независимый `Sealed Test Vault` + `Merge Train` с бисекцией, финопс/сторожей/OTel, полноценный Exception-Cockpit UI, строгую изоляцию `Phase B2` / клиентский контур / `ORCH-01..28` и десктопный `.exe`-инсталлятор.

---

## 2. Живая матрица проверенных GitHub-доноров (на 2026-12-07)

Все репозитории ниже проверены вживую через `gh api`; принятые решения извлекаются исключительно методом clean-room (архитектурные идеи, схемы, инварианты — **без копирования кода или промптов**).

| Репозиторий | Звёзды (2026-12-07) | Лицензия (SPDX) | Закреплённый SHA | Извлекаемый лучший механизм (Clean-Room) | Куда внедряется |
|---|---|---|---|---|---|
| `anomalyco/opencode` | `231,546` | `MIT` | `738db2451251` | Headless CLI + `ACP` сессионный профиль и унификация моделей | `T-278` |
| `github/spec-kit` | `154,272` | `MIT` | `be0c8d65066b` | SDD поток `specify -> plan -> tasks` и проверка трассировки AC | `T-279`, `T-283` |
| `paperclipai/paperclip` | `120,126` | `MIT` | `756cffc4520d` | Детерминированный pre-check очереди до пробуждения LLM, бюджетные лимиты и кокпит | `T-276`, `T-282` |
| `OpenHands/OpenHands` | `95,051` | `MIT` | `ac72fb50e0d5` | Изолированный loop воркера и уроки ограничения compaction/condenser | `T-278`, `T-279` |
| `aaif-goose/goose` | `57,390` | `Apache-2.0` | `fa09753f35bf` | MCP-first расширяемый воркер и явная политика подтверждения инструментов | `T-278` |
| `codewhale-hq/Codewhale` | `41,218` | `MIT` | *(release binary)* | Verifiable session receipts, OS sandboxing, Windows x64 дистрибуция | `T-281`, `T-284` |
| `musistudio/claude-code-router` | `38,509` | `MIT` | `6b6ca0cbc473` | Локальный маршрутизатор моделей для Канала B (API-ключи с изоляцией) | `T-278` |
| `gastownhall/beads` | `29,449` | `MIT` | `c9d5848a9f84` | Долговременный граф задач и хлебные крошки вместо эфемерного чата | `T-276`, `T-279` |
| `BloopAI/vibe-kanban` | `28,930` | `Apache-2.0` | `09576b3e6589` | UX-поток `задача -> attempt worktree -> inline diff -> PR` и фиксы Windows stop-kill | `T-277`, `T-282` |
| `openai/symphony` | `28,313` | `Apache-2.0` | `be10a1b79df7` | Контракт `WORKFLOW.md` (`after_create`, `before_run`, `after_run`) и proof-of-work пакеты | `T-279`, `T-280` |
| `a2aproject/A2A` | `26,863` | `Apache-2.0` | `33e0c1a62d5d` | Стандарт A2A v1.0.1 (`Agent Card`, `input-required`, webhooks) для облачных агентов | `T-278` |
| `gastownhall/gastown` | `19,017` | `MIT` | `94cc82289d2e` | Pull-only воркеры, `Refinery` (бисекция Merge Train), 3-уровневый Watchdog `Witness/Deacon/Dogs` | `T-277`, `T-280`, `T-281` |
| `OrchestratorInc/agent-orchestrator` | `15,549` | `Apache-2.0` | `3b9e12641ccc` | `Derived-Only UI`, детерминированные CI/PR `Reactions` (0 LLM токенов), `failed probe != death`, 4 полосы UX | `T-280`, `T-281`, `T-282` |
| `Portkey-AI/gateway` | `13,486` | `MIT` | `669825cbe89e` | Декларативные цепочки маршрутизации (`fallback`, `retry`, `loadbalance`, `conditional`) | `T-278` |
| `humanlayer/humanlayer` | `13,010` | `Apache-2.0` | `08f6748f390c` | Единая очередь HITL-исключений и согласований | `T-282` |
| `anomalyco/models.dev` | `7,858` | `MIT` | `e1479c2cb153` | Живая база моделей, лимитов контекста и тарифов (замена ручных таблиц) | `T-278` |
| `Tencent/LoopForge` | `6,460` | `NOASSERTION` | `74a86656e23d` | **Только концепция (код не брать!):** версионируемые LOOP-графы (Agent/Script/Human-gate) с привязкой к FR | `T-279` |
| `agentclientprotocol/agent-client-protocol` | `4,834` | `Apache-2.0` | `25c92555f663` | JSON-RPC 2.0 over stdio (`initialize`, `session/prompt`, перехват `session/request_permission`) | `T-278` |
| `openclaw/acpx` | `3,510` | `MIT` | *(npm/CLI)* | 30 унифицированных профилей headless ACP-клиентов с persistent session IDs | `T-278` |
| `snyk/agent-scan` | `3,323` | `Apache-2.0` | `2817e2daf047` | Защита от MCP tool rug-pull, отравленных описаний и вредоносных скиллов | `T-278`, `T-282` |
| `awslabs/cli-agent-orchestrator` | `1,908` | `Apache-2.0` | `9fd6f2425efe` | MCP-супервизор поверх нативных CLI с ограничениями инструментов | `T-278` |
| `Enderfga/claw-orchestrator` | `645` | `MIT` | `155da20004da` | Правило «прогон засчитан, только если прошли проверки, которые не писал агент», spend caps, fallbackEngines | `T-276`, `T-278`, `T-280` |

### Красные линии по лицензиям, архивам и ToS (Запрещено к заимствованию кода)
1. **AGPL-3.0 (запрещено копирование кода в V2):** `claude-squad`, `claudecodeui`, `opcode`, `ouijit`, `Atrium`.
2. **NOASSERTION / неясная лицензия / PolyForm / CC-BY-4.0:** `Tencent/LoopForge` (`NOASSERTION`), `BMAD-METHOD`, `claude-task-master`, `OpenBoard` (`PolyForm Noncommercial`), `autogen` (`CC-BY-4.0`, архив), `LiteLLM` (требует отдельной лицензионной проверки перед любым прямым импортом).
3. **Архивные проекты (не брать за основу):** `Roo-Code`, `daytona`, `automagik-si/forge`, `knowsuchagency/fulcrum`, `1code`, `get-shit-done`, `overstory`.
4. **Нарушения ToS провайдеров:** категорически отклоняется `CLIProxyAPI` / извлечение и проксирование потребительских OAuth-токенов (`sk-ant-oat*` и др.) в API-шлюз — Канал A (официальные CLI по подписке) и Канал B (оплаченные API-ключи) строго разделены.

---

## 3. Двадцать лучших инженерных механизмов для внедрения (`ARBITER v2`)

### Слой 1 — Ledger, транзакции и устойчивость к сбоям (`T-276`)
1. **Транзакционный бюджетный инвариант + Single-TX Permit Consumption:**
   - Ввести таблицы `permits` (`permit_id`, `operation_key`, `target`, `data_class`, `budget_reservation_id`, `expires_utc`, `nonce`, `consumed_utc`) и `reservations` (`reservation_id`, `cap_usd`, `settled_usd`, `unresolved_usd`, `state`).
   - Вход в `DISPATCH` допускается **только** при одновременном атомарном потреблении `permit`, создании резерва и проверке в одной SQLite-транзакции: `settled + unresolved_liability + active_reservations <= approved_cap(project, spec_epoch)`.
   - Правило `UNKNOWN != 0`: неизвестный биллинг (`usage_unknown = true`) учитывается по наихудшей оценке, списание идёт инкрементально в ходе прогона, а смена `spec_epoch` аннулирует неиспользованные резервы.
   - Учёт **CPAO** (Cost Per Accepted Outcome = совокупные затраты с учётом реворка и неудачных попыток / число принятых задач).
2. **4-осевой журнал эффектов и Recovery на Windows:**
   - Ортогональное разделение осей: `lifecycle` / `effect` (`NONE | POSSIBLE | APPLIED | INDETERMINATE`) / `cancel_intent` (`CANCEL_REQUESTED -> STOP_UNCONFIRMED | STOPPED`) и `stop_epoch`.
   - При перезапуске проверять `Win32_OperatingSystem.LastBootUpTime`: незавершённые прогоны предыдущей загрузки переводятся в сверку без угадывания PID; живые процессы проверяются по паре **`PID + StartTime`** (защита от повторного использования PID в Windows). События сна/гибернации корректируют таймеры лиза явно.
   - **Таймаут после внешнего вызова = `POSSIBLE`/`INDETERMINATE`, никогда не `FAILED`**, и никакой слепой `retry`, пока read-back не докажет `no_effect_proven`.
3. **Строгий `Assignment-Echo ACK` и привязка утверждений к источникам (уроки пилота Codex):**
   - Любой ответ воркера открывается строкой эхо-подтверждения: `Назначение подтверждаю — <task_id> / r<rev> / attempt <K> / <provider>`.
   - Каждое содержательное утверждение (`C1..Cn`) должно ссылаться на входной артефакт (`S0..Sn`, файл/SHA); **неизмеренные заявления о скорости/производительности автоматически отклоняются** до передачи на ревью.
   - Жёсткое разделение `Attempt` (повтор с теми же целями и AC) и `Revision` (любое изменение цели/AC/ограничений закрывает старое назначение и открывает `revision + 1`). Поздние ответы идут в аудит-лог, не меняя терминальное состояние; расхождение текста при том же ID ставит задачу на паузу сверки.

### Слой 2 — Изоляция процессов Windows и Pull-Only Git (`T-277`)
4. **Pull-Only топология и Fencing в Commit Trailers:**
   - Воркеры работают в изолированных worktrees (`0 remotes`), не имеют `git push`-прав и учётных данных. Оркестратор забирает изменения сам (`git fetch`) и валидирует в своём адресном пространстве `git diff --name-only base..head` строго в `write_set` и вне `deny_set`.
   - Локальные `.git/hooks` считаются лишь подсказкой UX: воркеры обязаны оставлять git-трейлеры `Task-Id` и `Lease-Epoch`, которые переживают `rebase` (в отличие от голых SHA) и не позволяют «проснувшемуся зомби» со старой эпохой попасть в `Merge Train`. Таблица `settlement` с `task_id UNIQUE` и `merge --ff-only` исключает двойное слияние.
5. **Windows Process-Tree & Path-Escape Guard:**
   - Атомарный захват файловых локов через `CreateNew`; **Win32 Job Objects (`KILL_ON_JOB_CLOSE`)** для гарантированного уничтожения дочерних деревьев (включая Node/Python/MSBuild подпроцессы, пропускаемые `taskkill /T`).
   - Запуск команд только массивом `argv` (`shell: false`), промпты передаются через файл/stdin (защита от CRLF, кириллицы и shell-инъекций), а `stdout/stderr` сливаются в файлы/ConPTY с явным закрытием дескрипторов до убийства процесса (исключение `WinError 32` и pipe deadlock).
   - Короткий ASCII-корень worktree с `core.longpaths=true` и `core.symlinks=false`; проверка пути перед чтением/патчем по реальному handle (`GetFinalPathNameByHandleW` / `lstat` на reparse points против `mklink /J`), `NoDefaultCurrentDirectoryInExePath=1` и принудительное отключение фоновых демонов (`MSBuild /nr:false`, `UseSharedCompilation=false`, `GRADLE_OPTS=-Dorg.gradle.daemon=false`, `CARGO_INCREMENTAL=0`).
6. **Защита от `Trust-Handoff` и `MALFEX`:**
   - Жёсткий `deny_set` по умолчанию запрещает воркерам изменять `.claude/settings.local.json`, `.vscode/tasks.json`, `.github/`, `rules/`, `core.fsmonitor`, git hooks, окружения и кеши CI.
   - Инструкции читаются только из доверенного подписанного корня; сторонние `.md` в проверяемом коде маркируются как `DATA`. Для фоновых воркеров действует профиль `AGENTS-HEADLESS.md` («не задавай уточнения в чат; при блокере верни структурированный JSON и завершись»).

### Слой 3 — Протоколы, шлюзы адаптеров и брокер секретов (`T-278`)
7. **Унификация через `ACP`, `MCP v2 Hub` и `A2A v1.0.1`:**
   - **ACP (`JSON-RPC 2.0 over stdio`):** единый драйвер для совместимых CLI (`codex`, `claude`, `opencode`, `gemini`, `kimi`, `kiro`, `antigravity`, `qoder`, `grok` и др.) с перехватом `session/request_permission` и проверкой против `write_set` и `CTRL-03`. Точное возобновление только по ID (`--resume <session_id>`, без `--last`).
   - **MCP v2 (2026-07-28) Hub:** поддержка `Streamable HTTP`, асинхронных `tasks` (`tasks/get`, `tasks/cancel`) и структурированных форм `InputRequiredResult`, а также **SHA-256 пиннинг описаний и схем всех MCP-инструментов** при каждом вызове против атак типа tool rug-pull.
   - **A2A v1.0.1 + L5 HTTP/WebSocket:** подписанные `Agent Cards` и состояния (`submitted -> working -> input-required -> completed/failed`) для облачных/внешних агентов (`Devin`, `Manus`) и единый HTTP/WS-адаптер (SSE + WebSocket `cancel-mid-stream`, привязанный к `cancel_intent`).
8. **Хостовый Credential Broker, Outbound DLP, Anti-SSRF и ZDR-матрица:**
   - Дочерние процессы **никогда не получают сырые API-ключи** в `process.env` — выдаются эфемерные lease-плейсхолдеры (`__DF_LEASE_*__`), которые подменяются только в локальном host egress proxy исключительно для разрешённых доменов.
   - Исходящий поток проходит DNS-пиннинг (защита от SSRF на RFC1918/loopback/link-local) и DLP-фильтр (`Gitleaks` + энтропия, fail-closed `403`).
   - Разделение ToS-каналов (`Канал A` подписочные CLI только для допустимых классов данных без проксирования OAuth; `Канал B` платные API с spend-cap; `Канал C` локальные модели). Чёткое правило: **`no-training != ZDR`** — таймаут или 429 на ZDR/NDA-конечной точке блокирует прогон, а не перебрасывает на не-ZDR провайдера.
9. **7-фикстурный Conformance Gate и живой каталог `models.dev`:**
   - Любой адаптер переходит из `CANDIDATE` в `TRUSTED` (индикатор `🟢`) лишь после прогона 7 синтетических тестов: ping, 20x JSON Schema `orch.result`, блокировка выхода за `write_set`, canary-тест утечки секрета, canary-инъекция из README, отмена/kill дерева с проверкой эффектов и timeout -> `INDETERMINATE`. Обновление версии CLI автоматически сбрасывает conformance до перепроверки.
   - Синхронизация справочника моделей, контекста и тарифов из `models.dev` поверх `pricing-catalog.json` и декларативные цепочки маршрутизации (`fallback`, `retry`, `conditional`, `Subscriptions-First`).

### Слой 4 — Компилятор контекста, DAG и `CR-Engine` (`T-279`)
10. **Context Compiler (`ctxpack.json`) с алгеброй бюджета:**
    - Перед запуском формируется компактный пакет `ctxpack.json` (`<= 4K–8K` токенов) с placeholder-маршрутизацией и AST-картой репозитория (`tree-sitter RepoMap`), соблюдающий неравенство:
      `T_rules + T_task + T_evidence + T_history + T_retrieval + R_output + R_tools + R_reasoning + R_safety <= W_context`.
    - При переполнении `T_rules` и контракт приёмки **не обрезаются никогда**: сначала отбор по релевантности, затем пагинация/суммаризация в `draft`-режиме с явным журналом `dropped[]`, иначе `BLOCKED_CONTEXT`. Скиллы в пакете ограничиваются (`<= 3` скилла / `<= 1500` токенов), **нечёткий семантический кэш для генерации кода запрещён**; ключи prompt-кэша изолированы по `(project, scope, spec_epoch, model)`.
11. **Параллельный DAG-планировщик, режим `Lead Write-Capable` и правило `N=1`:**
    - Запускаются **строго включённые и зелёные (`enabled + GREEN`)** ИИ. Непересекающиеся `write_set` исполняются параллельно (в отдельных worktrees под контролем `Resource Governor` по свободному RAM/CPU); пересекающиеся сериализуются детерминированно.
    - `Lead Coordinator` может писать код в собственном изолированном `write_set`-слайсе, но с обязательным кросс-вендорным ревью (`self_review = false`). Топология строго hub-and-spoke с `Artifact Bus` (ссылки SHA/diff вместо простыней в чате) и хуками жизненного цикла по образцу `WORKFLOW.md`.
    - Базовая эвристика масштаба — `N=1` воркер на карточку задачи; если мультиагентный режим для класса задач за 2 итерации не даёт прироста `>= +20%` к first-pass приёмке относительно `N=1`, класс возвращается к `N=1`.
12. **`CR-Engine` (Blast-Radius при изменении требований в полёте):**
    - Каждое задание привязано к `spec_epoch`. Изменение спецификации запускает классификацию активных задач: `UNAFFECTED` (продолжает), `SOFT_STALE` (дельта-ребейз в черновой worktree оркестратора), `INVALIDATED` (мягкий стоп, архив черновика в `archive/T-NNN-epoch-E`, перевыпуск с `Before -> After`), `COMPENSATION_NEEDED` или `SCOPE_BREACH`.

### Слой 5 — Независимая верификация, кросс-ревью и `Merge Train` (`T-280`)
13. **Sealed Test Vault, `Red-First Check` и diff-мутационное тестирование:**
    - Принцип `claw-orchestrator`: прогон засчитывается только при прохождении тестов, которые исполнитель **не писал и не может редактировать**. Оракул запускается в изолированной копии `base_sha + diff(write_set)`.
    - Обязательный **`Red-First Check`** (тест на баг обязан упасть на `base_sha` и пройти на `head_sha`), AST-фильтр слабых/пустых проверок (`assert True`, `.skip`), `git blame`-аудит авторства, diff-scoped мутационное тестирование (`>= 1` убитый мутант) и 5-значные статусы (`PASS | FAIL | SKIP | NOT_COVERED | NOT_APPLICABLE`, где `SKIP != PASS`).
14. **Двухуровневое кросс-вендорное ревью и Targeted Return Protocol:**
    - Вычисляется 5-осевой `independence_score` (`0.30*ProviderFamily + 0.20*Principal + 0.15*Binary + 0.25*ContextIsolation + 0.10*Lineage`; пороги `>= 0.65` стандарт и `>= 0.85` C3/High-Trust). Ревьюер получает строго обезличенный пакет (`spec + AC + base_sha..head_sha diff + отчёты тестов`) без чата-оправдания автора.
    - Регулярная калибровка ревьюеров на 20–50 задачах с искусственно внесёнными дефектами; срабатывание **Rubber-Stamp Detector** при доле одобрений `> 95%` (здоровый коридор `60–85%`).
    - Возврат на доработку только через **Targeted Return**: точный список прошедших AC, проваленных AC с `claim_id`, отсутствующим доказательством и требованием дельта-маркера, с отсеиванием замечаний без `requirement_id + evidence`.
15. **Детерминированные `Reactions` + `Refinery Merge Train` (`H/B/M/S`):**
    - Провалы CI, замечания ревью и конфликты слияния маршрутизируются обратно в `run_id` без сжигания токенов LLM на роутинг.
    - `Merge Train` проверяет точную четвёрку `H/B/M/S` (`head`, `base`, `merge_result`, `squash`), при конфликте в батче выполняет **бисекцию (`Refinery`)** для локализации ровно одного сбойного PR и выпускает `One-Shot Permit` для финального подтверждения владельцем.

### Слой 6 — FinOps, защита от деградации, сторожи и OTel (`T-281`)
16. **`Quota Guard v3` с гистерезисом + 6-шаговый `Seamless Relay`:**
    - Уровни канала: `GREEN (>30%) -> AMBER (10–30%) -> RED (<=10%) -> BLACK (0%)`; возврат в `GREEN` возможен только при `>=35%` и cooldown `>=15 мин` (защита от «дребезга» и разрушения prefix-кэша).
    - При `RED`: 45-секундный soft drain -> сохранение промежуточного diff в скрытую Git-ссылку `refs/relay/<task>` -> выпуск `Handoff Capsule <= 800` токенов -> перенос локов `write_set` без потери транзакции на другой легальный `GREEN`-канал (`CLI <-> API <-> IDE`).
17. **`Online Waste Monitor` + `Anti-Thrash` + 3-Tier Watchdog + OTel/Hash-Chain:**
    - 7 онлайн-сигналов каждые 30с: повтор `error_fingerprint` (`x3` сменить контекст/инструмент, `x5` стоп), осцилляция диффа `A->B->A` (`x2` стоп + кросс-вендорный RCA), `budget_pressure > 0.60` при `< 50%` AC, нулевой прирост за 8 шагов, ошибки инструментов `> 20%`, молчание `15/45` мин, `context > 0.85` (12 SRE Stop Rules).
    - 3-уровневый сторож (`Witness 30s` по `progress_cursor` с правилом `failed probe != death`, `Deacon 2m` по зомби/лизам, `Dogs 10m` по шторму ретраев -> `stop_epoch`).
    - Экспорт метрик OpenTelemetry (`gen_ai.*`), криптографическая цепочка аудита во внешний NDJSON (`H(n)=sha256(H(n-1)||event)`), verifiable session receipts и read-only `orch_*` инструменты в `df-mcp`.

### Слой 7 — Кокпит оператора, изоляция `B2`, сдача клиенту и `.exe` (`T-282..T-284`)
18. **Exception-First 5-Second Cockpit + Anti-Poisoning Dual-KB / Skill Quarantine (`T-282`):**
    - Статус в UI **никогда не хранится** как ручной флаг — только **Derived-Only** из событий и артефактов. Главная полоса — **`Exception Queue`** (`Needs You`, `UNKNOWN_EFFECT`, просроченный review, бюджетный лимит); запрет фальшивых `% complete` без базового плана (`NOT_ESTIMABLE`); кнопка подтверждения блокируется при несовпадении видимого дайджеста и реального `H/B/M/S`; WCAG 2.2 AA бейджи уровня доверия доказательств (`Claimed / Provider Receipt / Owner Attested / Independent Verified / Unknown`), `Why Panel` и метрика внимания владельца **`OAR <= 8` мин**.
    - Двойная БЗ + **4-стадийный карантин скиллов** (`QUARANTINE` [скан BiDi/curl/rule-override] -> `CANDIDATE` -> `ACTIVE` [reuse >= 3 + прирост] -> `DEPRECATED`) и блок закрытия повторяющихся багов (`recurrence >= 2`) без структурного барьера (тест/линт/хук).
19. **Фаза B2 (неадминистративный `df_worker` / Docker / microVM), 4-стороннее разделение приёмки и `ORCH-01..28` (`T-283`):**
    - Отдельная OS-учётка `df_worker` с NTFS `DENY` на Control Plane/DPAPI/SQLite и per-user Windows Firewall (или Docker/WSL2 без `automount`) + подписанный `Delegation Contract` для ночного `A3` только на внутренних `C1`-задачах с утренним `Exception Digest`.
    - Жёсткое разделение `TASK_ACCEPTED != MERGED != DELIVERED != CUSTOMER_ACCEPTED` (полный клиентский контур: `Brief -> SOW/ChangeOrder -> Requirements -> UAT -> Client Acceptance -> Handoff`).
    - Обязательная приёмка перед включением автономности: **28-тестовый сьют инъекции сбоев и безэффектного replay (`ORCH-01..28`)** + 5 Chaos + 8 Attack + `MALFEX`.
20. **Настольная установка `.exe` для Windows (`T-284`):**
    - Самостоятельный Windows x64 инсталлятор/лаунчер (без требования ручного открытия терминала) для `DF Control Center` + `ARBITER Core`, проверенный в clean-room установке и удалении, с сохранением локальной политики приватности, подписи и `node:sqlite` базы в `%LOCALAPPDATA%`.

---

## 4. Матрица трассировки (`Механизмы -> Карточки бэклога T-276..T-284`)

| Задача | Название | Покрытые механизмы из §3 |
|---|---|---|
| [`T-276`](../tasks/T-276-arbiter-permits-outbox-and-budget-tx.md) | Transactional Permits, Budget Invariant, Outbox & Crash/Pilot Protocol | № 1, 2, 3 |
| [`T-277`](../tasks/T-277-windows-runtime-job-objects-and-pull-only-git.md) | Windows Process Runtime (`Job Objects`, `ConPTY`, Reparse Guard) & Pull-Only Git + Anti-MALFEX | № 4, 5, 6 |
| [`T-278`](../tasks/T-278-acp-a2a-api-adapters-and-credential-broker.md) | Протокольные адаптеры (`ACP`, `MCP v2`, `A2A`, HTTP/WS), `models.dev`, 7-Fixture Conformance & Credential Broker | № 7, 8, 9 |
| [`T-279`](../tasks/T-279-context-compiler-dag-scheduler-and-cr-engine.md) | `ctxpack.json` Context Compiler, Параллельный `write_set` DAG, `Lead Write-Capable` и `CR-Engine` | № 10, 11, 12 |
| [`T-280`](../tasks/T-280-sealed-test-vault-cross-review-and-bisecting-merge-train.md) | Sealed Test Vault (`Red-First`), Cross-Vendor Review (`5-axis`, Calibration), `Reactions` & Bisecting `Merge Train` | № 13, 14, 15 |
| [`T-281`](../tasks/T-281-quota-guard-waste-monitor-watchdog-and-otel.md) | `Quota Guard v3` + `Seamless Relay`, `Online Waste Monitor`, 3-Tier Watchdog, `OTel gen_ai.*` & `df-mcp` `orch_*` | № 16, 17 |
| [`T-282`](../tasks/T-282-control-center-exception-cockpit-and-swarm-board.md) | Exception-First 5-Second Cockpit, Live Swarm Board, SVG-аналитика и 4-стадийный карантин скиллов в `DF Control Center` | № 18 |
| [`T-283`](../tasks/T-283-hard-isolation-b2-client-contour-and-orch-conformance.md) | Фаза B2 (`df_worker` / Docker), 4-актная клиентская приёмка и 28-тестовый сьют `ORCH-01..28` | № 19 |
| [`T-284`](../tasks/T-284-desktop-exe-installer-packaging.md) | Упаковка и подпись десктопного Windows `.exe` инсталлятора `DF Control Center + ARBITER` | № 20 |
