# T-272 — DF Control Center: Полный парк ИИ (19 провайдеров, 🟢/🔴 индикатор, выбор модели, IDE/API/CLI, Lead-запись и SVG-аналитика ARBITER)

Статус: done

## Цель

Обновить `DF Control Center` (`Фаза B`) под утверждённую архитектуру `ARBITER / Studio Dispatch v2.0`:
- Расширить встроенный каталог до **19 провайдеров** (`3` Главных: `Antigravity/Gemini`, `ChatGPT/Codex`, `Claude` с возможностью `Lead может писать код` + `16` Рабочих ИИ, включая `Genspark`, `Devin`, `Zed`, `Cursor`, `Manus`, `Perplexity` и многослотовый `ZCode` `maxConcurrent >= 2`).
- Ввести строгий аппаратный индикатор состояния **🟢 Зелёный / 🔴 Красный** (`computeProviderHealth`), переключатель каналов `IDE | API | CLI`, выбор модели (+ `+ Модель`), мгновенный 1-клик тумблер `Вкл / Выкл` (запускаются ТОЛЬКО включённые `🟢` ИИ), потолок волны до `32` слотов, мост к `ARBITER` SQLite WAL (`runtime.sqlite`) и глубокую аналитику + SVG-визуализации (`Model Leaderboard SVG`, `IDE/API/CLI Donut SVG`, `Provider × Domain Heatmap`, сортируемая таблица моделей).

## Зона файлов

- `control-center/providers-catalog.json`
- `control-center/pricing-catalog.json`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/adapters.mjs`
- `control-center/src/core/arbiter-bridge.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/components.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/control-center.test.mjs`
- `CHANGELOG.md`
- `tasks/T-272-control-center-full-fleet-analytics.md`
- `tasks/INDEX.md`

## Приёмка

- В `control-center/providers-catalog.json` присутствуют все `3` Главных и `16` Рабочих провайдеров с каналами `["IDE", "API", "CLI"]`, моделями по умолчанию, `apiEnvHints`, `leadWriteCapable` для Primary и `defaultMaxConcurrent: 2` для `zcode`.
- `computeProviderHealth` строго переводит отключённые или проблемные (`NOT_INSTALLED`, `AUTH_REQUIRED`, `API_KEY_REQUIRED`, `COOLDOWN_ACTIVE`, `QUOTA_EXHAUSTED`) ИИ в 🔴 `RED` (`dispatchEligible: false`) и показывает 🟢 `GREEN` только при готовности.
- `readArbiterLedgerSnapshot` безопасно читает `.work/arbiter/runtime.sqlite` (`model_telemetry_stats`, задачи, события), корректно деградируя при его отсутствии.
- UI `AI Fleet & Models` и `Quotas & Cost` содержит 1-клик тумблеры 🟢/🔴, переключатель `IDE/API/CLI`, чекбокс `Lead может писать код (LEAD_HYBRID)`, SVG Leaderboard, SVG Donut каналов, матрицу `Provider × Domain` и сортируемую таблицу по всем моделям.
- `npm run build` и `npm test` в `control-center/` проходят 100%, `dist/app.html` < 2 MB, и полный `quality-gate.ps1` + hosted CI проходят успешно.
