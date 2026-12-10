# T-297 — Control Center в IDE только для чтения

Статус: in_progress

## Цель

CC-SEC-01 / REM-P1-08. Оставить наблюдение в IDE. Оператор управляет состоянием из локального терминала под своей учётной записью Windows. T-297 переносит паузу, возобновление очереди и запуск волны с остановкой собственного дерева процессов в локальном сеансе оператора. Для других операций используются доступные штатные команды проекта либо отдельная задача на перенос.

## Зона файлов

- `control-center/src/core/token-craft-telemetry.mjs`
- `scripts/install-control-center.ps1`
- `tests/desktop-installer-checks.ps1`
- `control-center/src/core/http-egress.mjs`
- `control-center/src/core/cli-freshness.mjs`
- `control-center/src/core/project-viewer-bridge.mjs`

- `control-center/src/core/telemetry/sources.mjs`
- `control-center/src/core/telemetry/codex.mjs`
- `control-center/src/core/telemetry/claude.mjs`
- `control-center/src/core/telemetry/workbuddy.mjs`
- `control-center/src/core/telemetry/xiaomi-mimo.mjs`
- `control-center/src/core/telemetry/qoder.mjs`
- `control-center/src/core/telemetry/github-copilot.mjs`
- `control-center/src/core/telemetry/zcode.mjs`
- `control-center/src/core/telemetry/kiro.mjs`
- `control-center/src/core/telemetry/minimax-code.mjs`
- `control-center/src/core/telemetry/kimi.mjs`
- `control-center/src/core/telemetry/grok-bot.mjs`
- `control-center/src/core/telemetry/deepseek-harness.mjs`
- `control-center/src/core/telemetry/cursor.mjs`

- `control-center/src/core/adapters/claude.mjs`
- `control-center/src/core/adapters/provider-utils.mjs`
- `control-center/src/core/adapters/workbuddy.mjs`
- `control-center/src/core/adapters/xiaomi-mimo.mjs`
- `control-center/src/core/adapters/qoder.mjs`
- `control-center/src/core/adapters/github-copilot.mjs`
- `control-center/src/core/adapters/zcode.mjs`
- `control-center/src/core/adapters/kiro.mjs`
- `control-center/src/core/adapters/minimax-code.mjs`
- `control-center/src/core/adapters/kimi.mjs`
- `control-center/src/core/adapters/grok-bot.mjs`
- `control-center/src/core/adapters/deepseek-harness.mjs`
- `control-center/src/core/adapters/cursor.mjs`
- `control-center/src/core/adapters/declarative.mjs`
- `control-center/src/core/adapters/zed.mjs`

- `control-center/src/core/adapters/antigravity.mjs`
- `control-center/src/core/adapters/codex.mjs`
- `control-center/src/core/adapters/probes.mjs`

- `control-center/src/core/provider-health.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/telemetry-pricing.mjs`

- `control-center/scripts/build-ui.mjs`
- `control-center/src/ui/template.html`

- `control-center/providers-catalog.json`

- `tasks/T-297-control-center-readonly.md`
- `control-center/src/core/ide-tool-policy.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/core/adapters.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/components.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/analytics-views.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/scripts/operator.mjs`
- `control-center/scripts/run-owned-wave.ps1`
- `control-center/scripts/WindowsOwnedJob.cs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- MiniMax F-07. Уведомления, экран подключения и сообщение об ошибке загрузки собирать через DOM API. Единственная прямая вставка HTML в UI — шаблон основной панели. Штатный набор тестов проверяет инвариант.

- В сводке Token Craft `recentRuns.command` содержит имя известного инструмента или `other`. Аргументы, полные пути команд и исходный вывод CCR не передаются в IDE и MCP.

- MiMo A3-05. Все прямые HTTP-запросы Control Center проверяют адрес по правилам своего сервиса и отклоняют перенаправления. Установщик запрашивает каталог Antigravity напрямую через loopback и отклоняет перенаправления. Проверка сохраняет штатное поведение локальных сервисов и разрешённых внешних API. Сетевая политика дочерних CLI проверяется отдельно.

- MiMo A3-06. CSP разрешает JavaScript панели по хешу итогового скрипта. Клики по фону закрывают модалки и панели. Клики внутри контента и отдельные кнопки обрабатываются по назначению. Сборка не содержит встроенных обработчиков событий.

- Обычный MCP stdio открывает панель и читает карточку. Каталог ограничен серверным списком разрешённых операций. Операции вне списка блокируются и при прямом вызове.
- Dashboard и открытие панели не выдают полномочия записи. Ссылку с токеном Project Viewer сервер исключает из статуса и аналитики.
- Локальная команда отображает адресуемый конфиг, требует подтверждения в интерактивном терминале, меняет паузу через штатное хранилище и пишет аудит. При отказе подтверждения и перенаправлении ввода конфиг остаётся прежним.

- `wave run <tickets*.json>` требует интерактивного подтверждения конкретного манифеста и активной очереди. Задача создаётся в Windows Job Object. При прерывании завершаются участники задания, проверяется нулевой счётчик и возвращается код 130. У обычного завершения сохраняется код дочернего сценария. Режим MCP остаётся доступным для чтения.

- OPS-ROOT-01. При отсутствующем или недоступном Hub панель объясняет состояние, отключает представления очереди ИИ и сохраняет карточки V2. MCP сообщает статус и ограничивает чтение артефактов, требующих Hub. Проверить подключение, потерю доступа и восстановление через stdio.

- SEC-11. Карточки и отчёты возвращают относительные идентификаторы файлов, отчёт открывается внутри панели. Выдача, диагностика и ошибки MCP скрывают настроенные локальные корни.

- F-05. Фоновое обновление Copilot на Windows запускает нативный EXE или npm-загрузчик напрямую. Если найден только пакетный файл, RPC возвращает явный статус недоступности. Проверить обычный путь обнаружения из отдельного процесса с синтетическим PATH и npm-префиксом с пробелами и кириллицей.

- MiniMax F-07. Значения тарифов и текстовые показатели представления экономики экранируются при выводе. Числовые тарифы сохраняют прежнее отображение, специальные символы остаются данными в таблице и атрибутах.

- MiniMax F-07. Экранировать динамические поля таблицы очереди, номер PR, порог покрытия в списке уровней и число прогонов в рейтинге агентов. Числовой расчёт FirstPass сохраняет прежнее поведение.

- MiniMax F-07. Экранировать значения плана и метрики Project Viewer в аналитике. Ширина полос ограничена числом от 0 до 100.

- MiniMax F-07. Экранировать квоты, счётчики и версию CLI в карточках флота и сводке Project Viewer.

- MiniMax F-07. Экранировать заголовки и подсказки теплокарты темпа, процентили калибратора, сводные счётчики флота и карточек V2.

- MiniMax F-07. Проверять адрес до передачи в API хоста. Для PR разрешён HTTPS, для Project Viewer разрешён локальный HTTP, без учётных данных в URL.

- MiniMax F-06. Вынести расчёт готовности провайдера и тарификацию. Существующие пути импорта и имена экспортов сохраняются.

- MiniMax F-06. Выделить адаптеры Antigravity и Codex и общие локальные пробы. Сохранить порядок обнаружения, резервные результаты и существующие импорты.

- MiniMax F-06. Выделить реализации оставшихся встроенных адаптеров и их кэши в модули провайдеров. Сохранить общий реестр, публичный API и путь установленного загрузчика ZCode.

- MiniMax F-06. Не менее 15 отдельных модулей провайдеров. Адаптер Zed обнаруживает стандартную пользовательскую установку Windows без записи в PATH. Статус сохраняет режим IDE Relay и не раскрывает путь установки.

- MiniMax F-06. Разделить сборщики телеметрии, сохранив один файловый кэш, отложенную загрузку SQLite, агрегацию и прежние экспорты.

## Проверка и выпуск

База `1bd36831dd6d1038a163b684bff4ebb972cc9ba6`. На Windows с Node 24.22.1 и npm 12.2.1 прошли сборка Control Center, 38 тестов и `df gate -Quick -Json`. Проверка MCP использует обычный stdio. Команда оператора проверена с синтетическим конфигом для отмены, паузы, возобновления и журнала. Запуск через перенаправленный stdin завершился кодом 1 с `INTERACTIVE_TERMINAL_REQUIRED`.

Изолированный запуск `scripts/install-control-center.ps1` собрал панель и повторно прошёл все 38 тестов на файлах поставки. Установленная команда оператора отклонила перенаправленный ввод. Временная установка, `dist` и `node_modules` задачи удалены.

При подготовке рабочей установки обнаружен профиль без `hubRoot`. Операторская команда поддерживает явный `--data-dir`, совпадающий с `PLUGIN_DATA` у MCP. Тест проверяет запись только в конфиг заданного каталога. Настройка провайдеров, тарифов и расширений требует отдельных операторских команд. Встроенная панель работает в режиме чтения.

REPO-SEC-14. Тест точки входа MCP использует синтетические сегменты с кириллицей и пробелами под временным корнем ОС. Поведение сравнения пути и file URL сохраняется.

Изолированная копия Control Center прошла `npm ci --offline --no-audit --no-fund`, `npm run build` и `npm test` на Node.js 24.22.1. Временная копия удалена.

Дополнение REPO-SEC-14. Каталог ZCode использует переносимые аргументы CLI. Обёртку поставленного пакета адаптер продолжает находить по пути относительно собственного модуля. Регрессия проверяет отсутствие абсолютных значений в командах и аргументах каталога.

В исходной версии проверка переносимости указала на ZCode. После правки в отдельной копии прошли npm ci --offline, сборка и все 40 тестов, включая поиск штатной обёртки. Временная установка удалена.

- MiMo A3-05. HTTP-пробы Antigravity Language Server и DeepSeek остаются на исходных адресах. Модульный сценарий с подменой транспорта подтверждает политику перенаправлений и обычное чтение каталога Antigravity.
