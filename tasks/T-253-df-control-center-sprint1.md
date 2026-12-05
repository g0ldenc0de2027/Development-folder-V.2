# T-253 — DF Control Center (Спринт 1)

Статус: in_progress

## Цель

Создать модульное ядро, реестр адаптеров ИИ, MCP-сервер и самодостаточный UI плагина `DF Control Center` (`aux_pane` + `global` в Antigravity) для централизованного управления:
- 3 основными ИИ-платформами (`Antigravity` с живым каталогом моделей LS, `ChatGPT / OpenAI Codex CLI` с живым каталогом `models_cache.json` и уровнем рассуждений, `Anthropic Claude Code CLI` с выбором модели, effort и fallback);
- очередью тикетов, матрицей коллизий `WriteSet`, защитой `CTRL-03` и живыми действиями;
- живыми логами, скорбордом, журналом оператора и шлюзом GitHub PR / Hosted CI.

## Зона файлов

- `.gitignore`
- `control-center/**`
- `scripts/install-control-center.ps1`
- `tasks/T-253-df-control-center-sprint1.md`

## Приёмка

- Модульный реестр `control-center/src/modules/registry.mjs` и декларативный `control-center/capabilities.json` без жёстких путей хоста.
- Успешная сборка `dist/app.html` и прохождение `npm test` в каталоге развёрнутого плагина.
- Обнаружение плагина `df-control-center` локальным Antigravity LS и валидный `RefreshMcpServers`.
- Чистая проверка приватности (0 путей хоста в файлах репозитория).
