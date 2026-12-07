# ARBITER / Studio Dispatch v2.0 — Мастер-спецификация лучших инженерных практик, аудит GitHub-доноров и план внедрения (`T-275..T-288`)

- **Дата среза:** 2026-12-07
- **Базовый коммит `main`:** `5346d43d4eceff67f4bd964873295596397dd336` (Development Folder V2 / Studio OS V3 `1.0.0-v3.22` + `T-285`)
- **Статус документа:** Архитектурный стандарт и дорожная карта внедрения `DRAFT` (каждая последующая задача `T-276..T-287` переходит в `READY` после прохождения собственного Go/No-Go гейта)
- **Источники синтеза:** архив исследований мультиагентной работы (`DeepSeek v1.0`, `WorkBuddy ORCHESTRA v3.0`, `Qoder v2.0`, `Manus R3`, `GitHub Copilot R3`, `GitHub Copilot 2026-11-18`, `Kiro`, `ZCode GLM-5.3 v2.0`, `MiMo v2`, `Gemini-4-Hydrogen`, `Kimi Work`, `Ручной пилот OpenAI Codex v1.0`, `Universal AI Module 30 Protocols & 50 GitHub Projects`) + живая верификация **42** проверенных OSS-доноров (+ 4 проверенных red-line/архивных репозитория) от 2026-12-07 через `gh api`.

---

## 1. Базовая точка в репозитории (уже реализовано до `T-275`)

До создания этого документа в `main` уже введены и проверены:
- **`T-271` (Фаза A):** ядро `orchestrator/` (`Node.js 24 ESM + node:sqlite WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`), таблицы `coordinator_leases`, `waves`, `tasks`, `assignments`, `runs`, `model_telemetry_stats`, `reviews`, `events` (SHA-256 hash-chain), `bus_messages`, `merge_train`, 5 хаос-тестов и CLI `df orch`.
- **`T-272` — `T-274`:** обновлённый `DF Control Center` со встроенным парком из **21** ИИ (`3` Главных ИИ + `18` Рабочих, включая `Muse Wonder Full (Max)` и `Ergo (Amazon)`), выбором моделей, каналами `IDE/API/CLI`, режимом `Lead Write-Capable`, живыми индикаторами `🟢/🔴`, мостом к телеметрии ARBITER и автономным `node:sqlite`-фикстурным тестированием.
- **Слой A (`contracts/`, `StudioWorkflow.psm1`, `SpecEngine.psm1`, `ProjectFactory.psm1`, `ProjectHandover.psm1`):** JSON-схемы `orch.{task,result,evidence,review}.v1.schema.json`, 30 инструментов `df-mcp`, Dual-KB 2.0, `df gate` и `quality-gate.ps1`.

**Что остаётся закрыть в `T-276..T-287`:** транзакционные permits и бюджетный инвариант, Windows-изоляцию (`Named Pipes + PID`, `Job Objects`) и pull-only Git, 9-канальные протокольные адаптеры (`ACP`, `MCP v2`, `A2A`, HTTP/WS, `App-Server`, `Playwright-MCP Bridge`) с хостовым брокером секретов, полиглот-фабрику `stack-profile.v1.json + mise.exe`, компилятор контекста + параллельный DAG + `CR-Engine` / `OpenSpec`, независимый `Sealed Test Vault` + `Merge Train` с бисекцией + `refs/arbiter/state` Outbox, финопс/сторожей/OTel/Empirical Bayes, би-темпоральную БЗ + `SkillRL`, Exception-Cockpit UI, строгую изоляцию `Phase B2` / клиентский контур / `ORCH-01..28` и десктопный `.exe`-инсталлятор.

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
| `Fission-AI/OpenSpec` | `76,600` | `MIT` | `7413e4142d8e` | Brownfield baseline-as-is и дельты изменений `openspec/changes/CR-NNNN/` | `T-279` |
| `microsoft/playwright-mcp` | `40,641` | `Apache-2.0` | `1c3292069e5e` | `L3` runtime UI/WCAG 2.2 AA проверка через accessibility tree + Supervised Browser Bridge (`Ch-9`) | `T-278`, `T-280` |
| `aquasecurity/trivy` | `40,072` | `Apache-2.0` | `568ebeb9094c` | Единый `L2` аудит уязвимостей, лицензий, misconfig и SBOM | `T-280` |
| `jdx/mise` | `36,848` | `MIT` | `60a3866672fc` | Универсальный Rust-менеджер полиглот-тулчейнов (`mise.exe`) для 9 стеков без засорения хоста | `T-286` |
| `iOfficeAI/AionUi` | `34,692` | `Apache-2.0` | `e108b6b56b1a` | Десктопный пульт 24/7 для 20+ CLI-агентов, cron-триггеры и каталог ACP | `T-278`, `T-282` |
| `getzep/graphiti` | `33,370` | `Apache-2.0` | `736cc2a1bf96` | Би-темпоральные рёбра БЗ (`valid_from/valid_to` + `tx_from/tx_to`) и контроль свежести | `T-287` |
| `letta-ai/letta` | `25,673` | `Apache-2.0` | `8816d3a85168` | Git-версионируемые Context Repositories и структурированная иерархия памяти | `T-279`, `T-287` |
| `The-PR-Agent/pr-agent` | `16,933` | `MIT` | `c5af43a14fc9` | Архитектура независимого diff-ревью PR с привязкой к контрактам | `T-280` |
| `omnigent-ai/omnigent` | `11,706` | `Apache-2.0` | `4a1e003c00f9` | Мета-обвязка над Claude Code/Codex/Cursor/Pi: политики файлов, бюджеты и HITL | `T-278`, `T-279` |
| `anchore/syft` | `10,035` | `Apache-2.0` | `d41af9e3af4d` | Детерминированная генерация `SPDX-2.3` и `CycloneDX` SBOM в `L2` | `T-280`, `T-283` |
| `OpenHands/software-agent-sdk` | `1,463` | `MIT` | `ee11fe36459e` | Разделение `/pause` vs `/interrupt` (<=5с), `SIGKILL -> server_restart`, `409/429`, `confirmation_policy` + `<secret-hidden>` маскинг | `T-276`, `T-278`, `T-281` |
| `microsoft/agent-framework` | `201` | `MIT` | `557dc618d178` | Anti-TOCTOU двойная проверка PR (`head/base SHA`, лимит `3000` файлов, `previous_filename`, `assertPRRevisionMatches`) | `T-280`, `T-283` |
| `langchain-ai/langgraph` | `45,950` | `MIT` | `84dae966cf9a` | Паттерн durable state-graph с checkpoint/resume, interrupts и thread isolation (без навязывания Python-рантайма) | `T-276`, `T-279` |
| `crewAIInc/crewAI` | `61,605` | `MIT` | `a1628671e92d` | Разделение детерминированного Flow-контура и ролевых агентов (подтверждает hub-and-spoke + явный state machine) | `T-279` |
| `SWE-agent/SWE-agent` | `20,936` | `MIT` | `3ea751c087f3` | Agent-Computer Interface (ACI), ограничивающий шумные выводы инструментов и формат редактирования файлов | `T-278`, `T-279` |
| `SWE-agent/mini-swe-agent` | `10,381` | `MIT` | `04d809ceab9d` | Минималистичный bash-цикл и явный бюджет шагов/стоимости как эталон простоты против избыточных обвязок | `T-276`, `T-278` |
| `FoundationAgents/MetaGPT` | `71,580` | `MIT` | `11cdf466d042` | Концепция SOP-ролей и артефакт-ориентированного контракта передачи (при отказе от свободного чата агентов) | `T-279` |
| `temporalio/temporal` | `24,925` | `MIT` | `c973d3f23eac` | Эталон durable execution (идемпотентность, event-sourced replay, разделение workflow vs activity с side-effects) | `T-276`, `T-283` |
| `PrefectHQ/prefect` | `24,297` | `Apache-2.0` | `42dc77457ad1` | Наблюдаемые графы задач с политиками retry, concurrency limits и явными артефактами прогона | `T-276`, `T-281` |
| `SWE-bench/SWE-bench` | `6,304` | `MIT` | `02e7a74ffd0b` | Методология воспроизводимого регрессионного бенчмарка по закреплённым коммитам (для 50-задачного эталона V2) | `T-283` |

### Красные линии по лицензиям, архивам, безопасности и ToS (Запрещено к заимствованию кода)
1. **AGPL-3.0 / ELv2 (запрещено копирование кода в V2):** `claude-squad`, `claudecodeui`, `opcode`, `ouijit`, `Atrium`, `Paradev (superset)`, веб-интерфейс `tokscale` *(для `tokscale` допустима только идея Rust CLI-парсера, распространяемого под `MIT`)*.
2. **NOASSERTION / NONE / Restriction Rider / PolyForm / CC-BY / NC:** `ruvnet/ruflo` *(отвергается полностью по security — см. п. 5)*, `Tencent/LoopForge` (`NOASSERTION`, `sha:74a86656e23d`), `bmad-code-org/BMAD-METHOD` (`56,310★`, `NOASSERTION`, `sha:5b9138e610fb`), `Dicklesworthstone/mcp_agent_mail` *(устарел)* и `Dicklesworthstone/mcp_agent_mail_rust` (`302★`, `NOASSERTION` с OpenAI/Anthropic Restriction Rider, `sha:839311560413`), `VictorTaelin/OptMem` (`2,503★`, `NONE`, `sha:1fb164cf3902`), `joelhooks/swarm-tools` (`758★`, `NONE`, `sha:b6852530c3dc`), `claude-task-master`, `OpenBoard` (`PolyForm Noncommercial`), `Cockpit-tools` (`CC BY-NC-SA 4.0`), `langgenius/dify` (`162,569★`, `NOASSERTION`, `sha:aea3763286e4` — **Modified Apache-2.0**: запрещает multi-tenant workspaces без коммерческой лицензии, запрещает изменять/удалять LOGO/copyright в `web/`, допускает одностороннее ужесточение условий и заявляет appearance patent; не OSI permissive — копирование кода запрещено), `n8n-io/n8n` (`213,372★`, `NOASSERTION`, `sha:99337787b19e` — **Sustainable Use License 1.0**: бесплатно только для внутреннего/некоммерческого использования, `.ee.` файлы требуют Enterprise-лицензии, ветки кроме `master` не лицензированы; копирование кода запрещено), `microsoft/autogen` (`61,970★`, `CC-BY-4.0`, **`archived: true`**, `sha:8390985108cb`), `BerriAI/litellm` (`64,669★`, `NOASSERTION`, `sha:1b47d9144bc6`, смешанный Rust/Python + `enterprise/`, корневой `LICENSE` отсутствует на стандартном пути — требует отдельного юр-аудита). Допустимо заимствовать только чистые архитектурные идеи в clean-room переработке.
3. **Архивные проекты (не брать за основу):** `microsoft/autogen` (`archived: true` на 2026-12-07 в пользу `microsoft/agent-framework`), `Roo-Code`, `daytona`, `automagik-si/forge`, `knowsuchagency/fulcrum`, `1code`, `get-shit-done`, `overstory`.
4. **Нарушения ToS провайдеров:** категорически отклоняется `CLIProxyAPI` / извлечение и проксирование потребительских OAuth-токенов (`sk-ant-oat*` и др.) в API-шлюз — Канал A (официальные CLI по подписке) и Канал B (оплаченные API-ключи) строго разделены.
5. **Подтверждённый security-контрпример (`ruvnet/ruflo`, `83,058★`, `MIT`, `sha:c106d79f195f`):** критическая уязвимость `CVE-2026-59726 (RufRoot, CVSS 10.0)` — открытый порт `0.0.0.0:3001` без аутентификации с прямым `terminal_execute`. Запрещено к использованию; в V2 закреплена обязательная архитектура `Named Pipes` + проверка PID ядром ОС и проверка инструментов внутри самого ядра.

### 2.2. Глубокий кодовый разбор ключевых GitHub-конкурентов (статический аудит исходников на 2026-12-07)

Проверка проведена напрямую по реальным файлам исходного кода и спецификаций конкурентов (без доверия рекламным README и без копирования кода):

1. **`Enderfga/claw-orchestrator`** (`MIT`, `sha:155da20004da`):
   - `src/verify/protected-tests.ts`: перед стартом прогона оркестратор хеширует **сырые байты с диска** (в обход Git clean-фильтров, `.gitattributes` и CRLF) не только всех тестовых файлов и конфигов тест-раннеров (`vitest/jest/playwright/cypress/pytest/conftest/mocharc/phpunit`), но и **конфигов линтинга, форматирования и типизации** (`tsconfig*.json`, `eslint.config.*`, `.eslintrc*`, `.prettierrc*`). Это блокирует подмену правил (атака `ImpossibleBench`, `arXiv:2510.20270`), при этом код честно фиксирует слепые зоны (`#[cfg(test)]` в Rust, `vite.config.*`, `pyproject.toml`, `.gitignore`-файлы) как непокрытые (`NOT_COVERED`). Внедряется в `T-280`.
   - `src/handoff.ts`: межагентная передача (`Seamless Relay` / смена движка) закрепляет исходный запрос целиком (`PINNED_OPENING_CHARS = 8_000`) и вставляет маркеры пропусков `omittedBefore` вместо обрезки по кольцевому буферу `getHistory()`, не трогая недокументированные внутренние файлы сессий провайдеров. Внедряется в `T-281`.
   - `src/capability-fallbacks.ts`: универсальный 4-компонентный слой фолбэков (`plan`, `compaction` через `<conversation_summary>`, **`askAside`** — одноразовая read-only сессия того же движка с историей для ответов на боковые вопросы без срыва основного воркера, и `structured-output`). Внедряется в `T-278`.
2. **`OrchestratorInc/agent-orchestrator`** (`Apache-2.0`, `sha:3b9e12641ccc`):
   - `backend/internal/adapters/agent/activitystate/activitystate.go`: эталонный маппинг hook-событий в состояние активности (`session-start`/`user-prompt-submit`/`pre|post-tool-use`/`permission-resolved` -> `active`; `stop`/`stop-failure` -> `idle`; `permission-request` -> `waiting_input`, а не `blocked`, чтобы подавлять авто-подталкивания, оставляя живой ввод оператора).
   - `backend/internal/adapters/agent/agy/*` + `agentbase/native_resume.go`: чёткое разделение слоёв адаптера (`activity`, `auth`, `bridge`, `hooks`, `native_resume`).
   - `CONTEXT.md`: жёсткое разделение `Loopback Listener` (`127.0.0.1`) и опционального `LAN/Mobile Listener` с per-source lockout и строгим запретом отдавать маршруты управления демоном / `shutdown` наружу. Внедряется в `T-278`, `T-284`.
3. **`gastownhall/gastown`** (`MIT`, `sha:94cc82289d2e`) и **`gastownhall/beads`** (`MIT`, `sha:c9d5848a9f84`):
   - `gastown::docs/design/architecture.md`: двухуровневая модель ролей (**`Town / Портфель`** `hq-*` vs **`Rig / Проект`** `<prefix>-*`), выделенный эфемерный сторож **`Boot`** для триажа и перезапуска упавшего `Deacon` (решение проблемы «кто сторожит сторожа»), плюс поведенческие eval-тесты ролей (`gt-model-eval/tests/*` для `witness`, `deacon`, `refinery`). Внедряется в `T-281`.
   - `beads`: аудит `dolt_worktree_remote_test.go` подтверждает накладные расходы и блокировки Dolt на Windows worktrees — подтверждён выбор `ARBITER` на едином `node:sqlite WAL`.
4. **`iOfficeAI/AionUi`** (`Apache-2.0`, `sha:e108b6b56b1a`) и **`paperclipai/paperclip`** (`MIT`, `sha:756cffc4520d`):
   - `AionUi::docs/architecture/overview.md`: строгая 3-рантаймовая модель десктопа (`Renderer` имеет **ноль** доступа к Node.js/OS API; весь доступ к ОС только через явные `contextBridge`-модули и отдельный backend-сервис). Внедряется в `T-284`.
   - `paperclip::adapter-plugin.md` + `AionUi::examples/acp-adapter-extension/aion-extension.json`: отказ от жёсткого `z.enum` в пользу открытой строковой валидации `adapterTypeSchema`, мутабельного реестра адаптеров (`registerAdapter` / `assertKnownAdapterType`) и декларативных расширений `contributes.acpAdapters[]`. Внедряется в `T-278`.
5. **`omnigent-ai/omnigent`** (`Apache-2.0`, `sha:4a1e003c00f9`):
   - `.oss-scanner/threat_model.md` и `.github/scripts/security-scan/{exfil-scan.py,secret-scan.py,sensitive-paths.sh,lint-workflow-misuse.py}`: формальная модель угроз, приравнивающая любой вывод агента, результат инструмента, веб-страницу, содержимое репо и ответ MCP к поверхности prompt-инъекции, подкреплённая CI-сканерами утечек и злоупотребления workflow. Внедряется в `T-283`.
6. **`openai/symphony`** (`Apache-2.0`, `sha:be10a1b79df7`), **`BloopAI/vibe-kanban`** (`Apache-2.0`, `sha:09576b3e6589`) и **`Fission-AI/OpenSpec`** (`MIT`, `sha:7413e4142d8e`):
   - `symphony::SPEC.md` (`§§6.2, 8.6, 16, 17`): динамическая перезагрузка workflow-контракта, очистка терминальных worktrees на старте (`startup terminal workspace cleanup`) и эталонная 7-областная матрица conformance-тестов. Внедряется в `T-283`.
   - `vibe-kanban`: модульное разделение крейтов `executors`, `git`, `desktop-bridge`, `preview-proxy`, `relay-client/control` (чёткая граница моста к UI).
   - `OpenSpec`: активный экшен-ориентированный процесс дельт (`docs/editing-changes.md`, `docs/reviewing-changes.md`), тогда как `docs-lab/reference/architecture/design-decisions.md` в апстриме оказался WIP-заглушкой — подтверждение правила сверять реальный код и схемы, а не обзорные страницы.
7. **`OpenHands/software-agent-sdk`** (`MIT`, `sha:ee11fe36459e`):
   - `.agents/skills/verify-agent-server/references/feature-map/F05-run-pause-interrupt.md`: чёткая разница между `/pause` (даёт текущему tool-шагу завершиться и записать observation, останавливая цикл до следующего вызова LLM; после `SIGKILL` в состоянии `paused` статус остаётся `paused`) и `/interrupt` (прерывает зависшую модель/инструмент `<= 5с`, пишет `InterruptEvent` + `AgentErrorEvent` с тем же `tool_call_id`, чтобы при `resume` модель получила факт прерывания); строгие коды `409` при конкурентном `/run` и `429` при превышении `max_concurrent_runs`; при `SIGKILL` во время tool call — `AgentErrorEvent` с `recovery_reason: "server_restart"` и `classification: {"kind": "internal", "retryable": false}`; `stuck detection` на 4 одинаковых парах action/observation отдельно от `MaxIterationsReached`. Внедряется в `T-276`, `T-281`.
   - `.agents/skills/verify-agent-server/references/feature-map/F08-confirmation-security-secrets.md` + `agent-server-rest-api-breakage.yml`: переключаемая в рантайме `confirmation_policy` (`NeverConfirm | AlwaysConfirm | ConfirmRisky` с `threshold` и `confirm_unknown: true`, паркующая вызов в `waiting_for_confirmation` до `accept: true/false`); подключаемый `security_analyzer` (`Pattern | LLM | PolicyRail`, fail-closed при сбросе); шифруемые в состоянии runtime-секреты `StaticSecret / LookupSecret`, инъектируемые только при упоминании и маскируемые как `<secret-hidden>` в выводах терминала, ответах субагентов **и** текстовых ответах модели (`MessageEvent`), с сохранением только redacted-плейсхолдера при отсутствии ключа шифрования. Внедряется в `T-278`.
8. **`microsoft/agent-framework`** (`MIT`, `sha:557dc618d178`):
   - `.github/scripts/check_pr_workflow_changes.js` (+ `merge-gatekeeper.yml`, `python-api-compatibility.yml`): эталон **anti-TOCTOU** проверки PR: начальный fetch PR (`head.sha`, `base.sha`, проверка `changed_files <= 3000` против потолка пагинации GitHub API), полный обход файлов с проверкой **и `filename`, и `previous_filename`** (ловит переименование в/из `.github/workflows/`), затем повторный fetch PR с fail-closed отказом при несовпадении `files.length !== initial.changed_files` или дрейфе `head.sha`/`base.sha`, плюс `assertPRRevisionMatches` непосредственно перед любой мутацией PR. Внедряется в `T-280`, `T-283`.
9. **`BerriAI/litellm`** (`NOASSERTION`, `sha:1b47d9144bc6` — только архитектурные идеи, без копирования кода):
   - `.github/workflows/cost-map-guard.yml` (+ `cost-map-pins-recheck.yml`, `guard-fork-dependencies.yml`): checkout **доверенного `base.sha`** (`persist-credentials: false`), получение `merge_base` и `HEAD_SHA` через API и запуск проверки тарифной карты из доверенной базы — блокирует незаметную порчу `pricing-catalog.json` из ненадёжных PR. Внедряется в `T-278`, `T-280`.
   - `.github/semgrep/rules/security/no-claude-directory.yml`: явное правило-блокер уровня `ERROR` на коммит любых файлов в `/.claude/**` против утечки локальных разрешений, путей worktree и секретов в Git. Внедряется в `T-277`, `T-280`.
10. **Архитектурные уроки `GitLab Duo Agent Platform`, `Temporal` / `Prefect` / `LangGraph` / `SWE-bench` / `mini-swe-agent` (по отчёту `GitHub Copilot 2026-11-18`):**
    - **Урок безопасности `GitLab Duo setup_script`:** пользовательский `setup_script` в сторонних системах выполняется *до* активации Sandbox Runtime (SRT) и получает доступ к окружению хоста, а отсутствие SRT способно тихо откатить запуск в unsandboxed-режим -> в `ARBITER` закреплён жёсткий fail-closed инвариант: **никакие хуки репозитория (`setup_script` / `after_create`) не исполняются до активации песочницы/брокера, и при недоступности песочницы прогон немедленно блокируется без отката на прямой запуск на хосте**.
    - `Temporal` / `Prefect` / `LangGraph` подтверждают разделение детерминированного оркестратора (replayable state machine) и изолированных activities с внешними side-effects; `mini-swe-agent` и `SWE-bench` задают минималистичный ACI-профиль и 50-задачный регрессионный бенчмарк по закреплённым коммитам.

---

## 3. Тридцать один отобранный инженерный механизм (`ARBITER v2`)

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

### Слой 8 — Полиглот-фабрика стеков и самоэволюция БЗ / навыков (`Gemini-4-Hydrogen`, `T-277..T-287`)
21. **Защита Named Pipes + `GetNamedPipeClientProcessId()` и `NtQuerySystemInformation` (`T-277`):**
    - Полный отказ от локального HTTP без auth: Control Plane слушает только Windows `Named Pipes` с DACL на User SID и явным `DENY` для Low Integrity / AppContainer; воркеры получают ограниченный pipe с проверкой PID ядром через `GetNamedPipeClientProcessId()`, а проверка `DANGEROUS_TOOLS` живёт в ядре `executeTool()`.
    - Для устранения блокировок удаления worktrees поверх `TerminateJobObject` выполняется диагностика `CWD`-локов через `NtQuerySystemInformation(SystemHandleInformation)`, так как стандартный `RmGetList` не видит процессы, удерживающие папку только как текущий каталог.
22. **Полиглот-фабрика `stack-profile.v1.json` + `mise.exe` + Worktree-Safe CAS кэши (`T-286`):**
    - Единый декларативный контракт стека поверх портативного `mise.exe` для **9** стеков (Python, Node/TS, Rust/Tauri, Go, C#/.NET, Java/Kotlin, Flutter, C/C++, SQL/Data) с разделением на общие read-only/hardlink кэши (`UV_CACHE_DIR`, `PNPM_STORE_DIR`, `CARGO_HOME`, `SCCACHE_DIR`, `GOMODCACHE`, `NUGET_PACKAGES`, `GRADLE_USER_HOME`, `PUB_CACHE`) и изолированные per-worktree каталоги артефактов сборки (`CARGO_TARGET_DIR`, `.venv`, `obj/bin`, `build/`).
    - Матричная проверка совместимости фактических версий (`effective toolchain`) перед `S6` и обязательный статус `NOT_COVERED` для незаявленного стека или платформы (`BLOCKED_ON_WINDOWS`, например для сборки iOS).
23. **Полный 9-канальный транспорт `uniai v2` и горячее подключение `manifest.yaml` (`T-278`):**
    - К `ACP`, `CLI`, `API`, `A2A` и `MCP v2` добавляются: нативные `App-Server` протоколы (`codex app-server`, `zcode.cjs app-server`, `opencode serve`), локальный контур инференса (`Ollama / LM Studio / vLLM` — **единственный разрешённый канал для `SECRET_LOCAL_ONLY`**) и изолированный `Supervised Playwright-MCP Bridge` для `Web-Only` подписок с выделенным профилем и немедленной паузой `awaiting_human` при логине, 2FA или CAPTCHA.
    - Подключение новых ИИ описывается в `manifest.yaml` с `vendor_family`, `egress_class` и `instruction_byte_limit` (чтобы критические правила не обрезались лимитами вроде `24000` байт); разбор CLI JSON обязан проверять `is_error`, `status` и `permission_denials`, не доверяя одному `exit 0`.
24. **`S2-AUTO Ambiguity Breaker`, `T-000 Contract Freeze` и `tests/proposed/T-NNN/` (`T-279`, `T-280`):**
    - В автономном режиме уточнений (`S2-AUTO`) высокий `ambiguity_score` (менее 80 структурированных токенов) или триггер риска `Standard/Full` (ПДн, деньги, auth, удаление данных) запрещает молча замораживать архитектуру и выводит компактную карточку допущений/сметы.
    - Перед стартом параллельных воркеров задача `T-000` замораживает и хеширует контракты (`contracts.lock.json`: `openapi.yaml`, `asyncapi.yaml`, `data-model.md`, миграции, `ADR`, `threat-model.md`), а предлагаемые воркерами тесты в `tests/proposed/T-NNN/` проходят AST-фильтр, `Red-First Check` и кросс-ревью до попадания в `Sealed Test Vault`.
25. **Single-Writer Outbox `refs/arbiter/state` + `L2 Syft/Trivy` + `L3 Playwright-MCP WCAG` (`T-280`, `T-282`):**
    - Реестры багов и улучшений (`NEW -> TRIAGED -> ASSIGNED -> FIXED -> VERIFIED_CLOSED`) хранятся в `runtime.db` и фиксируются отдельными JSON-файлами по UUID в служебную ссылку `refs/arbiter/state/ledger/{bugs,improvements}/<UUID>.json`, не загрязняя кодовые worktrees и не создавая конфликтов в `Merge Train`. Перевод в `VERIFIED_CLOSED` доступен только Верификатору по `merge_result_sha`, а открытый `P0`-баг ставит `RELEASE_BLOCKED`.
    - Контур `L2` интегрирует `Syft` (`SPDX-2.3`/`CycloneDX`) и `Trivy` (CVE/лицензии), а `L3` использует `Playwright-MCP` + `axe-core` для живой проверки WCAG 2.2 AA, 18 тем, RTL и 10 локалей.
26. **Динамические навыки `SkillRL + SkillsBench` и би-темпоральная БЗ с `Freshness Radar` (`T-287`):**
    - Скиллы по формату `agentskills.io` рождаются на лету (в том числе через `SkillRL` — рекурсивную дистилляцию сбоев в чёткие негативные ограничения) строго в `QUARANTINE`, затем `1-shot Sandbox Replay` переводит их в `CANDIDATE`, а полноценный A/B `SkillsBench` в `ACTIVE` запускается оффлайн **только при `reuse_count >= 3`** (экономия токенов в 10×), с консолидацией каждые 14 дней (`<= 3` скилла / `<= 1500` токенов в запуске, tombstoning без удаления).
    - В локальной БЗ реализуются би-темпоральные рёбра (`valid_from/valid_to` + `tx_from/tx_to`), древовидная карта навигации `OptMem TREE/`, `Freshness Radar` (`STALE_REVIEW_REQUIRED` при устаревании источников/lockfiles) и `Sanitizer` промоушена в общую БЗ (удаление доменной привязки, локальных путей, секретов + фиксация `origin_commit_sha`).
27. **Privacy Firewall для маршрутизатора, `Empirical Bayes P50/P80/P95` и `smoke-verify` артефакта (`T-278`, `T-281`, `T-283`):**
    - Внешние System-1 маршрутизаторы для `INTERNAL/CONFIDENTIAL` видят только обезличенный структурный вектор (`task_type`, `lang`, `loc_delta`, `file_count`, `budget_tier`) без кода и путей; выбор Главного ИИ может опираться на `ChiefScore = 0.60 * LocalAcceptanceComposite + 0.40 * ArenaAgentCodeNorm`.
    - Предиктор длительности (`Empirical Bayes` + 2000 Монте-Карло итераций по DAG) разделяет `agentComputeHours`, `reviewAndGateHours` и `humanReviewWaitHours`, показывает честный бейдж `CALIBRATING (n < 15)` и поднимает `P1` при дрейфе почасовой сверки биллинга `> 3%`.
    - В финальном пакете сдачи заказчику (`S8`) обязателен прогон `smoke-verify` **поверх установленного артефакта** (`testedArtifactSha256 == artifacts[].sha256`).

### Слой 9 — Управляемость рантайма, anti-TOCTOU, P0..P3 и 50-задачный бенчмарк (`GitHub Copilot 2026-11-18` + `OpenHands` / `Agent-Framework` / `LiteLLM`, `T-276..T-283`)
28. **`Pause` vs `Interrupt`, `SIGKILL -> server_restart`, `409/429` и fail-closed уровни прав `P0..P3` (`T-276`, `T-277`):**
    - Чёткая семантика `/pause` (дождаться завершения текущего tool-шага и остановиться до нового LLM-вызова; переживает `SIGKILL` как `paused`) против `/interrupt` (отмена зависшего вызова `<= 5с` с записью `InterruptEvent` + `AgentErrorEvent` на том же `tool_call_id` для безопасного `resume`), коды `409` (конкурентный `/run`) и `429` (`max_concurrent_runs`), классификация `SIGKILL` во время tool-шага как `recovery_reason: "server_restart"` (`retryable: false`).
    - 4-уровневая fail-closed модель прав (`P0 Observe` / `P1 Local Isolated` / `P2 Task Branch` / `P3 Privileged External Effect`): непроверенный раннер автоматически деградирует до `P0` read-only; единая точка политики для UI/CLI/API (запрет обходного «agent API»); **запрет запуска `setup_script`/`after_create` до включения песочницы и запрет тихого отката в unsandboxed-режим** (урок GitLab Duo), плюс запрет коммитов `/.claude/**`.
29. **5 версионируемых anti-lock-in интерфейсов, `confirmation_policy`, `<secret-hidden>` маскинг и `cost-map-guard` (`T-278`, `T-280`):**
    - Пять стабильных контрактов адаптации без привязки к одному вендору: `ProviderAdapter`, `CodingWorkerAdapter`, `RepoAdapter`, `SandboxProfile`, `TestProfile` с переносимым экспортом состояния workflow и evidence.
    - Переключаемая в рантайме `confirmation_policy` (`NeverConfirm | AlwaysConfirm | ConfirmRisky` с `confirm_unknown: true` -> `waiting_for_confirmation`), fail-closed `security_analyzer` и шифруемые runtime-секреты с обязательным маскированием `<secret-hidden>` в терминале, делегатах субагентов **и** `MessageEvent`.
    - Проверка изменений `pricing-catalog.json` (тарифной карты) из **доверенного `base.sha`** с `persist-credentials: false` (урок `cost-map-guard.yml`).
30. **Anti-TOCTOU инспекция PR и политика `previous_filename` + потолок `3000` файлов (`T-280`, `T-283`):**
    - Любая автоматическая проверка PR-диффа, workflow-файлов и `deny_set` выполняет двойной fetch ревизий (`head.sha` / `base.sha` до и после обхода файлов), явно проверяет потолок GitHub API (`changed_files <= 3000` — иначе fail-closed эскалация), инспектирует **и `filename`, и `previous_filename`** (защита от переименования в `.github/workflows/` или защищённые каталоги) и вызывает `assertPRRevisionMatches` непосредственно перед любой мутацией/merge.
31. **7-кортеж корреляции, `OTel Attribute Allowlist` и 50-задачный эталонный бенчмарк (`T-281`, `T-283`):**
    - Единая 7-компонентная корреляция всех событий, спанов и квитанций: `project_id / task_id / run_id / assignment_id / attempt_id / provider_call_id / commit_sha`.
    - Строгий **OTel attribute allowlist** и обязательная санитизация секретов/ПДн до выхода телеметрии с хоста (защита от *observability leakage* — утечки исходников, токенов и путей в трассы).
    - Пиннованный 50-задачный регрессионный бенчмарк по целевым стекам (методология `SWE-bench`): порог приёмки `>= 80%` на базовом профиле, `0` пропущенных критических seeded-дефектов и `100/100` по тестам дедупликации/stale-fencing.

---

## 4. Матрица трассировки (`Механизмы -> Карточки бэклога T-276..T-287`)

| Задача | Название | Покрытые механизмы из §3 |
|---|---|---|
| [`T-276`](../tasks/T-276-arbiter-permits-outbox-and-budget-tx.md) | Transactional Permits, Budget Invariant, Outbox & Crash/Pilot Protocol | № 1, 2, 3, 28 |
| [`T-277`](../tasks/T-277-windows-runtime-job-objects-and-pull-only-git.md) | Windows Process Runtime (`Job Objects`, `Named Pipes + PID`, Reparse/CWD Guard) & Pull-Only Git + Anti-MALFEX | № 4, 5, 6, 21, 28 |
| [`T-278`](../tasks/T-278-acp-a2a-api-adapters-and-credential-broker.md) | 9-канальные адаптеры (`ACP`, `MCP v2`, `A2A`, `App-Server`, `Playwright-MCP`, `manifest.yaml`), Privacy Firewall & Credential Broker | № 7, 8, 9, 23, 27, 29 |
| [`T-279`](../tasks/T-279-context-compiler-dag-scheduler-and-cr-engine.md) | `ctxpack.json`, `S2-AUTO` Ambiguity Breaker, `T-000` Freeze, Параллельный DAG, `Lead Write-Capable` & `CR-Engine / OpenSpec` | № 10, 11, 12, 24 |
| [`T-280`](../tasks/T-280-sealed-test-vault-cross-review-and-bisecting-merge-train.md) | Sealed Test Vault (`tests/proposed/`), `L2 Syft/Trivy`, `L3 Playwright`, Cross-Vendor Review, `Reactions` & `Merge Train` | № 13, 14, 15, 24, 25, 29, 30 |
| [`T-281`](../tasks/T-281-quota-guard-waste-monitor-watchdog-and-otel.md) | `Quota Guard v3` (`Seamless Relay`), `Online Waste Monitor`, Watchdog, `Empirical Bayes ETA`, Drift Alert & `OTel` | № 16, 17, 27, 31 |
| [`T-282`](../tasks/T-282-control-center-exception-cockpit-and-swarm-board.md) | Exception-First 5-Second Cockpit, Live Swarm Board, Outbox `BUGS/IMPROVEMENTS` & SVG-аналитика в `DF Control Center` | № 18, 25 |
| [`T-283`](../tasks/T-283-hard-isolation-b2-client-contour-and-orch-conformance.md) | Фаза B2 (`df_worker` / `docker sbx` WHP), 4-актная приёмка + `smoke-verify` артефакта и `ORCH-01..28` | № 19, 27, 30, 31 |
| [`T-284`](../tasks/T-284-desktop-exe-installer-packaging.md) | Упаковка и подпись десктопного Windows `.exe` инсталлятора `DF Control Center + ARBITER` | № 20 |
| [`T-286`](../tasks/T-286-polyglot-stack-profile-and-mise-worktree-caches.md) | Полиглот-фабрика `stack-profile.v1.json`, `mise.exe` и worktree-безопасные общие CAS-кэши для 9 стеков | № 22 |
| [`T-287`](../tasks/T-287-skillrl-bitemporal-kb-and-freshness-radar.md) | Самоэволюция навыков (`SkillRL`, `SkillsBench` при `reuse >= 3`), би-темпоральная БЗ (`OptMem TREE/`) и `Freshness Radar` | № 26 |
