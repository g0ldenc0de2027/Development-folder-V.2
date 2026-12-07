# T-290 — Подключить ИИ `WorkBuddy AI` с официальным каталогом моделей, Thinking Effort и локальной диагностикой в `DF Control Center`

Статус: done

## Цель

Подключить **WorkBuddy AI** (`workbuddy-ai`) в рабочий парк `DF Control Center` и телеметрию `ARBITER`:
- Синхронизировать в `control-center/providers-catalog.json` актуальный официальный каталог моделей `WorkBuddy AI` (`auto`, `max-model`, `hy4std`, `hy4flash-free`, `hy4flash`, `minimax-m4`, `deepseek-v4.1-flash`, `gpt-6.2-astra`, `gpt-6-astra`, `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6-sol`, `gpt-6.1-terra`, `gpt-6-luna`, `grok-4.7`, `gemini-4-hydrogen`, `gemini-4-argon`, `gemini-3.8-flash`, `glm-5.4`, `glm-5.3`, `glm-5.3-flash`, `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3`, `step-5`, `minimax-m3.1-flash`) с окнами контекста, метками `Free now` / `Pro Only`, тарифами расхода и поддержкой `Thinking effort` (`low`, `medium`, `high`, `xhigh`, `max`).
- Добавить в `control-center/src/core/adapters.mjs` (`discoverWorkBuddyCatalog`) read-only локальное обнаружение установленного клиента WorkBuddy Desktop, встроенного официального CLI (`codebuddy-lite-wb.mjs` / `package.json`) и актуального продуктового кэша `acc-product-config-v3` (без чтения или расшифровки приватных ключей/сессий).

## Зона файлов

- `control-center/providers-catalog.json`
- `control-center/src/core/adapters.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/dist/app.html`
- `control-center/test/control-center.test.mjs`
- `CHANGELOG.md`
- `tasks/T-290-connect-workbuddy-ai.md`
- `tasks/INDEX.md`

## Приёмка

- В `control-center/providers-catalog.json` провайдер `workbuddy-ai` поддерживает `supportsEffort: true`, каналы `IDE / CLI / API`, флаг `--effort`, модели с актуальными уровнями усилия и окнами контекста.
- `discoverWorkBuddyCatalog` в `control-center/src/core/adapters.mjs` корректно читает метаданные версии Desktop + встроенного CLI и каталог моделей из локального кэша продукта с безопасным фоллбэком на статический каталог.
- Unit-тесты в `control-center/test/control-center.test.mjs`, сборка `npm run build`, кросс-вендорное ревью `codex exec`, локальный `quality-gate.ps1` и облачный CI проходят без ошибок.
