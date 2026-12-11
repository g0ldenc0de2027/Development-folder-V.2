# DF Control Center (`v1.0.0`)

Unified read-only MCP App (`df-control-center`) for monitoring `Development folder V.2` and the local Multi-AI Fleet inside Antigravity / MCP-capable IDEs.

## Architecture

- `src/server/mcp-server.mjs` — MCP stdio server using `fileURLToPath(import.meta.url)` entrypoint resolution (safe for paths with spaces and Cyrillic).
- `src/modules/` — Modular domain panels and tool handlers (`mission-control`, `project-analytics`, `fleet-models`, `usage-economics`, `queue-workbenches`, `logs-scoreboard`, `pr-release-gate`, `projects-factory`, `spec-gate-security`, `knowledge-base`, `backup-handover`, `template-evolution`, `extensions-system`) with schema validation and `Projects/*` Day-1 auto-discovery (`origin: workspace_auto`). MCP exposes the reviewed read operations from `src/core/ide-tool-policy.mjs`.
- `src/core/` — Config store (CAS persistence + `projectPlans`, explicit `unavailable` status per `FR-009` when `kbRoot` is unreachable without silent fallback), pure Day-1 schedule & cost estimator (`project-lifecycle.mjs`: milestone roadmap, SPI, burndown, daily/weekly/monthly/all aggregation), live `ProjectViewerBridge` (`project-viewer-bridge.mjs`) exposing `ProjectProgress`/`ProjectForecast`/`ProjectCost`/`ProjectVelocity` data without duplicating formulas, streaming incremental telemetry collector (`telemetry-collector.mjs`), bounded `df-runner.mjs` (`processOk`/`payloadValid`/`gateStatus`/`timedOut`), LRU-bounded `process-supervisor.mjs`, loopback/HTTPS CSRF allowlist (`adapters.mjs`), and extended secret redaction (`redaction.mjs`).
- `src/ui/` — Interactive bundled MCP App with two-level navigation (top horizontal primary menu across 5 groups + contextual left vertical submenu across 15 views, `analytics-views.mjs`, `delivery-views.mjs`, `engineering-views.mjs`, `operations-views.mjs`, `components.mjs`, `app.mjs`, `transport.mjs`) with single-flight + sequence-guarded polling and `esc()` HTML escaping against stored XSS.
- `package-lock.json` & `default-extensions.json` — Exact dependency pins (`@modelcontextprotocol/ext-apps`, `@modelcontextprotocol/sdk`, `zod`, `esbuild`) and shipped default extension registry.

## Prerequisites & Commands

- **Runtime:** `Node >= 22.5.0`, `npm >= 10.0.0` (verified against `config/runtime-support.json` by `df doctor -Release`), `PowerShell >= 7.6.10`.
- **Install & Verify:**

```powershell
cd control-center
npm ci
npm run build
npm test
```

- **Install Plugin Update (staging + build/test + atomic swap with rollback):**

```powershell
pwsh -NoProfile -File scripts/install-control-center.ps1 -PluginDir "<plugin-install-dir>"
```

## Security & Supply-Chain Controls

- **Tool Input & AuthZ:** The MCP server uses the same allowlist for tool discovery and dispatch, including individual actions on mixed tools. The dashboard contains no write credential or Project Viewer access URL. Client metadata and MCP Apps visibility do not confer write permissions.
- **CTRL-03 Protected Paths:** Paths are normalized with `path.posix.normalize` before protected-path checks (`ctrl03Safe` computed from explicit `writeSet`, `testCommand` restricted by allowlist).
- **CSRF & Secret Hygiene:** CSRF tokens are sent only over loopback/HTTPS origins; `redaction.mjs` strips AWS/Google keys, bearer tokens, bare JWTs, lowercase passwords, and connection strings.
- **HTTP destinations:** Antigravity Language Server and Project Viewer use loopback. DeepSeek model discovery and npm freshness checks use their configured public HTTPS origins. These requests reject redirects. The installer connects directly to Antigravity Language Server and also rejects redirects. Networking by external CLIs is governed by the host.
- **Supply Chain:** `control-center/package-lock.json` is tracked under `.github/dependabot.yml` (`npm` ecosystem) and scanned by `df deps audit` + hosted CI (`npm ci && npm run build && npm test`).

## Проверка GitHub Copilot CLI на Windows

Фоновое обновление панели запускает Copilot RPC напрямую через нативный `copilot.exe` или через Node.js с npm-загрузчиком Copilot. Если в PATH найден только пакетный файл без подходящей точки входа, панель показывает «RPC недоступен». Локальные данные и каталог моделей остаются доступны по мере наличия.

## Доступность Hub

Панель сообщает, если каталог Hub не настроен или недоступен. В этом режиме она показывает карточки V2 вместо недоступной очереди ИИ. MCP оставляет чтение карточек V2 и журналов текущих процессов. Виды артефактов, требующие Hub, исчезают из схемы инструмента и возвращают явный отказ при прямом вызове. Статус панели обновляется при повторном опросе.

## Пути в ответах MCP

Карточки задач и отчёты возвращают путь относительно V2 или Hub. Отчёт открывается внутри панели по идентификатору тикета. В данных панели и сообщениях MCP настроенные локальные каталоги отображаются под метками `[Hub]`, `[V2]`, `[KB]` и другими. Отдельные значения с абсолютным путём вне этих каталогов скрываются. Это сокращает выдачу путей хоста при сохранении полезного текста журналов.

## Локальный терминал оператора

Запустите команды из каталога `control-center` настроенной установки. Команда покажет путь к конфигу очереди и попросит ввести `pause` или `resume`. Для записи действуют права текущей учётной записи Windows на конфиг и журнал операций.

```powershell
node scripts/operator.mjs queue pause
node scripts/operator.mjs queue resume
```

Если установка использует каталог данных Antigravity (`PLUGIN_DATA`), передайте его явно. При наличии `workspace-roots.json` команда загрузит ту же конфигурацию, что и MCP-сервер. При пустом `hubRoot` она использует `control-plane-config.json` из указанного каталога. Пример для обычного профиля Antigravity

```powershell
$pluginData = Join-Path $env:USERPROFILE '.gemini/antigravity/plugin_data/df-control-center'
node scripts/operator.mjs queue pause --data-dir $pluginData
node scripts/operator.mjs queue resume --data-dir $pluginData
```

Пауза запрещает запуск новой волны через штатный обработчик Control Center. Уже запущенные задачи продолжают работу. Операции записываются в `logs/operator-audit.jsonl` каталога оркестратора или в `operator-audit.jsonl` каталога данных Antigravity. При ошибке журнала после подтверждения проверьте фактическое состояние очереди в панели перед повтором. Подтверждение в терминале защищает от случайного запуска. Процессы с правом записи под той же учётной записью входят в доверенную локальную среду.

Для запуска волны в том же терминале укажите манифест из настроенного Hub.

```powershell
node scripts/operator.mjs wave run tickets-manifest.json
```

Команда попросит ввести `run tickets-manifest.json`, проверит, что очередь активна, и запустит волну с действующими параметрами очереди. Вывод волны поступает в терминал. `Ctrl+C` завершает эту волну вместе с участниками её Windows Job Object. При исчезновении процесса оператора закрывается его канал управления, а завершение помощника освобождает дескриптор задания. Команда ждёт завершения всей группы и возвращает код корневого процесса или 130 при прерывании. Журнал фиксирует запрос и итоговый код. Для запуска нужны Windows x64 и PowerShell 7.6 LTS из поддерживаемой матрицы V2.

Для создания задач, синхронизации адаптеров и резервного копирования используйте штатные команды `df task new`, `df agents sync` и `df backup run`. Управление чужими или ранее запущенными процессами, редактирование провайдеров, тарифов и расширений пока недоступны в этом интерфейсе. Аналитика IDE показывает сохранённые данные и локально обнаруженные проекты. Запуск Project Viewer выполняется отдельно.

## Rule 15 Internationalization Exception (`[OWNER-GATE] A4`)

Per approved owner decision **`A4`**, DF Control Center (`control-center/`) is a local developer-only IDE MCP App intentionally delivered with Russian UI labels on the owner's workstation and therefore carries an explicit Rule 15 exemption in `spec/ТЗ.md` (`NFR-006`). End-user / portable dashboard UI in `scripts/project-viewer.html` maintains full 10-locale Rule 15 localization (`87` keys × `10` locales = `870` strings).

## Проверка происхождения установки

В установленной папке `.df-control-center-managed` содержит SHA исходной ревизии, статус исходников, SHA-256 lockfile и SHA-256 файла `install-manifest.json`. Пересчитайте хеш манифеста, затем хеш каждого указанного в нём файла. Список включает скопированные исходники и `dist/app.html`. При установке из рабочего дерева Git копируются отслеживаемые и неигнорируемые файлы из каталогов поставки. Локальная конфигурация путей и установленные зависимости верхнего уровня в манифест не входят. При установке из экспорта без собственного рабочего дерева Git ревизия остаётся неизвестной. Если npm создаёт lockfile, его хеш тоже записывается.

`sourceState: clean` означает, что установщик увидел один HEAD и чистое состояние исходников Control Center, конфигурации расширений и скрипта установки до и после сборки. `modified` отмечает обнаруженные локальные изменения, `unavailable` — отсутствие подтверждённой ревизии. Это локальная запись для сверки файлов. Доверенный экземпляр манифеста следует сохранить вместе со свидетельствами выпуска. `dependencyMode` показывает способ подготовки зависимостей, а `testsPassed: null` означает, что тесты при установке пропущены.
