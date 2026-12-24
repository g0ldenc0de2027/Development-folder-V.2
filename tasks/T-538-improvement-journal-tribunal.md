# T-538 — Improvement Journal, Blind Cross-Vendor AI Tribunal & 3-Tier KB Accounting

Статус: done

## Цель

Построить непрерывный контур самоулучшения и учёта находок в DF Control Center:
1. **2-трековый триаж**: Fast-Fix на месте (`auto_fixed` без лишнего трения) и Журнал улучшений (`IMP-NNNN`) для серьёзных, кросс-модульных, архитектурных, безопасных и аудит-находок с дедупликацией по `fingerprint` (`repeat_count`).
2. **Фильтр по БЗ (0 токенов)**: проверка локальной `KB2` и Общей БЗ (включая `detectKbContradictions`) до запуска ИИ-инспекторов.
3. **Слепой кросс-вендорный трибунал ИИ-инспекторов**: обезличенный blind-промпт, выбор инспекторов другого семейства моделей (дешёвый слой `WorkBuddy hy4.1-flash 0.00x` + `MiMo`/`DeepSeek`, тяжёлый `Codex`/`ZCode`/`Qoder` для `P0`/безопасности/архитектуры или по кнопке) и кворумный вердикт.
4. **3-уровневая память**: Журнал → Локальная `KB2` (`knowledge/inbox`) → Карантин Общей БЗ (`data/knowledge/inbox` через 3 гейта с подтверждением в 1 клик).
5. **Вкладка «Журнал улучшений»** в расширенном и минимальном режимах + MCP-инструмент `app_improvement_journal_action`.

## Зона файлов

- `config/pure-l1a-manifest.json`
- `tasks/INDEX.md`
- `tasks/T-538-improvement-journal-tribunal.md`
- `control-center/capabilities.json`
- `control-center/package.json`
- `control-center/src/core/improvement-journal-logic.mjs`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/improvement-journal-view.mjs`
- `control-center/src/ui/views/minimal-mode-view.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/test/cross-ide-handoff.test.mjs`
- `control-center/test/improvement-journal.test.mjs`

## Приёмка

- `improvement-journal-logic.mjs` зарегистрирован в `config/pure-l1a-manifest.json` и проходит G-01.
- `improvement-journal-store.mjs` использует `node:sqlite` + `attachSqliteWalValve` и зарегистрирован в Guard 1.
- `app_improvement_journal_action` полностью классифицирован в `tool-auth-policy.mjs` (Default-Deny).
- Вкладка «Журнал улучшений» проходит `ds:audit` = `10.0/10 [PREMIUM] (blockers: 0)`.
- `test/improvement-journal.test.mjs` и все проверки репозитория проходят без регрессий.
