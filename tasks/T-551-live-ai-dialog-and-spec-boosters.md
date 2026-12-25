# T-551 — Wave 2: Live `ai-dialog` (Fleet CLI + `kb_recall`) & Live `spec-studio` Boosters (Radar + Fleet CLI + Cross-Vendor Critic)

- **Статус**: `done`
- **Ветка**: `task/T-551-live-ai-dialog-and-spec-boosters`
- **Цель**: Подключить живые вызовы флота ИИ (headless CLI через `improvement-inspector-runner`) и `kb_recall` (локальная и подключённая Общая БЗ) в `ai-dialog` (`dialog.v1`), а также живой `Radar Scout Pro`, флот ИИ и кросс-вендорного критика в 6 бустеров `spec-studio` с честным отображением ошибок и без превышения `AT-DS-11`.

## Зона файлов

- `tasks/T-551-live-ai-dialog-and-spec-boosters.md`
- `tasks/INDEX.md`
- `control-center/package.json`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/ui/views/ai-dialog-view.mjs`
- `control-center/src/ui/views/spec-studio-view.mjs`
- `control-center/test/wave2-live-dispatch.test.mjs`

## Критерии приёмки

- [x] `fleet-prompt-runner.mjs` (L1b I/O) переиспользует `buildInspectorInvocation` / `defaultCliExecutor`, нормализует ID провайдеров, парсит NDJSON/JSON/текст с редакцией секретов и выполняет `recallKbContext` по локальной и подключённой Общей БЗ (с фильтрацией `draft`/`confidential`/`restricted` и `ё`→`е`).
- [x] `ai-dialog` `send_message` выполняет реальный `kb_recall`, запускает живой CLI (single или параллельный cross-vendor для `council_blind`/`audit_duplicate`), честно ставит `execution_mode: 'live_cli' | 'host_draft' | 'live_error'`, возвращает `AI_CLI_UNAVAILABLE` при сбое всех CLI и сохраняет совместимость с `T-532`/`T-550`.
- [x] `spec-studio` `run_boosters` с `live: true` запускает реальный `kb_recall`, `evaluateIdeaWithRadar` (с fallback на CLI) для `osint_competitors`, живых доноров/research/council/cross-vendor critic через `runFleetPrompt`, прогоняет всё через `sanitizeUntrustedReconItem` (`untrusted: true`) и честно заполняет `boosterReport` + `warning`.
- [x] `ai-dialog-view.mjs` и `spec-studio-view.mjs` честно показывают пилюли `live`/`ошибка`/`черновик`/`БЗ:N`, ошибки/предупреждения и укладываются в `AT-DS-11` (`<= 1,386,677 B`) и `ds:audit 10.0/10 [PREMIUM]`.
- [x] Регрессионные тесты `wave2-live-dispatch.test.mjs`, живой smoke-тест `mimo.exe`, кросс-ревью `WorkBuddy hy4.1-flash`, `quality-gate.ps1` и Hosted CI зелёные.
