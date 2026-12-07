# T-278 — Протокольные адаптеры (ACP, MCP v2, A2A, HTTP/WS), models.dev, 7-Fixture Conformance и Credential Broker

Статус: done

## Цель

Превратить каталог из 21 ИИ (`IDE / API / CLI`) в реальный, унифицированный и безопасный слой исполнения: внедрить протоколы `ACP`, `MCP v2`, `A2A v1.0.1`, HTTP/WebSocket-шлюз, живой каталог `models.dev`, 7-фикстурную проверку адаптеров и хостовый брокер секретов.

## Ключевые механизмы и доноры

- **ACP + CLI Unified Runtime (`agentclientprotocol/agent-client-protocol`, `openclaw/acpx`, `anomalyco/opencode`, `Enderfga/claw-orchestrator`):** JSON-RPC 2.0 over stdio драйвер с перехватом `session/request_permission` под политику `write_set`/`CTRL-03`, точным возобновлением `--resume <session_id>`, парсингом NDJSON терминальных событий и фиксацией фактического `auth_mode_actual`.
- **MCP v2 Hub & Tool Rug-Pull Guard (`snyk/agent-scan`, `aaif-goose/goose`, `awslabs/cli-agent-orchestrator`):** поддержка Streamable HTTP, `tasks` и `InputRequiredResult`; SHA-256 пиннинг описаний и JSON-схем всех инструментов MCP перед каждым вызовом с автоматическим карантином при изменении.
- **L5 HTTP/WebSocket + A2A v1.0.1 + `models.dev` (`Portkey-AI/gateway`, `musistudio/claude-code-router`, `a2aproject/A2A`, `anomalyco/models.dev`):** отмена в реальном времени по WebSocket, подписанные `Agent Cards` для асинхронных облачных воркеров (`Devin`, `Manus`), декларативные цепочки `fallback/retry` (`Subscriptions-First`) и синхронизация тарифов/контекста из `models.dev`.
- **Полный 9-канальный `uniai v2`, `manifest.yaml` и `Privacy Firewall` (`Gemini-4-Hydrogen §6.2, §8.2`, `iOfficeAI/AionUi`, `omnigent-ai/omnigent`, `microsoft/playwright-mcp`):** подключение нативных `App-Server` протоколов (`codex app-server`, `zcode.cjs app-server`, `opencode serve`), локального контура (`Ollama / LM Studio / vLLM` — единственный канал для `SECRET_LOCAL_ONLY`) и `Supervised Playwright-MCP Bridge` (`Ch-9`, отдельный профиль с немедленной паузой `awaiting_human` при логине/2FA/CAPTCHA); горячее описание в `manifest.yaml` с `instruction_byte_limit` (против обрезания правил при `24000`+ байтах), строгий разбор `is_error`/`permission_denials` поверх `exit 0`, обезличенные структурные векторы для внешнего маршрутизатора (`TypeSafe Jev`) и `ChiefScore` (`0.60 Local + 0.40 arena.ai`).
- **Host-Side Credential Broker, DLP & ToS/ZDR Firewall:** дочерние процессы получают лишь эфемерные lease-плейсхолдеры (`__DF_LEASE_*__`); локальный egress proxy подставляет реальные ключи только для разрешённых доменов после DNS-пиннинга (anti-SSRF) и `Gitleaks`/энтропийного DLP (`403` fail-closed). Жёсткое правило `no-training != ZDR`: при отказе ZDR-шлюза NDA-код блокируется без скрытого фолбэка на не-ZDR провайдера; проксирование потребительского OAuth (`CLIProxyAPI`-класс) запрещено.
- **7-Fixture Conformance Gate:** допуск в `🟢 GREEN` только после 7 проверок (`ping`, `20x schema`, `write_set block`, `secret canary`, `README injection canary`, `cancel + effect check`, `timeout -> INDETERMINATE`).
- **Кодовые механизмы из разбора конкурентов (`claw-orchestrator`, `paperclip`, `AionUi`, `OrchestratorInc`):** универсальный 4-компонентный слой фолбэков (`plan`, `compaction` через `<conversation_summary>`, **`askAside`** — read-only боковая сессия без срыва основного воркера, `structured-output` из `src/capability-fallbacks.ts`); открытая строковая валидация `adapterTypeSchema` + мутабельный реестр адаптеров и декларативный манифест `contributes.acpAdapters[]`; канонический дерривер hook-событий (`active` / `idle` / `waiting_input`, подавляющий авто-nudges без полной блокировки).
- **5 anti-lock-in интерфейсов, `confirmation_policy`, `<secret-hidden>` маскинг и `cost-map-guard` (`OpenHands/software-agent-sdk::F08`, `BerriAI/litellm::cost-map-guard.yml`, `GitHub Copilot 2026-11-18`):** версионируемые контракты `ProviderAdapter`, `CodingWorkerAdapter`, `RepoAdapter`, `SandboxProfile`, `TestProfile`; переключаемая в рантайме `confirmation_policy` (`NeverConfirm | AlwaysConfirm | ConfirmRisky` + `confirm_unknown: true` -> `waiting_for_confirmation`), fail-closed `security_analyzer`, шифруемые runtime-секреты с маской `<secret-hidden>` в терминале, делегатах и `MessageEvent`, а также проверка обновлений `pricing-catalog.json` строго относительно доверенного `base.sha`.

## Зона файлов

- `orchestrator/src/adapters/acp-client.mjs`
- `orchestrator/src/adapters/api-gateway.mjs`
- `orchestrator/src/adapters/a2a-client.mjs`
- `orchestrator/src/adapters/mcp-hub.mjs`
- `orchestrator/src/adapters/credential-broker.mjs`
- `orchestrator/src/adapters/models-sync.mjs`
- `orchestrator/src/adapters/conformance-runner.mjs`
- `orchestrator/src/router/six-step-router.mjs`
- `orchestrator/test/adapters-and-broker.test.mjs`
- `tasks/T-278-acp-a2a-api-adapters-and-credential-broker.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`

## Приёмка

- Проверено на canary-стенде: в `process.env` дочернего процесса воркера 0 реальных API-ключей; любая попытка утечки канареечного секрета или обращения к RFC1918/постороннему домену возвращает `403`.
- Все 7 фикстур conformance проходят для моков `ACP`, `CLI`, `API` и `A2A`, а смена хеша инструмента MCP или версии CLI автоматически переводит провайдера в `🔴 RED (NOT_ROUTABLE)`.
- Для NDA/CONFIDENTIAL задач отказ ZDR-провайдера блокирует запуск и никогда не отправляет код в подписочный Канал A или не-ZDR API.
