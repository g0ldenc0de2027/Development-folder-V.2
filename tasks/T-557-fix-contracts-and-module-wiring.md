# T-557 — Wave 2: Fix P0/P1 Contracts & Control Center Business Logic Wiring

- **Статус**: `done`
- **Ветка**: `task/T-557-fix-contracts-and-module-wiring`
- **Цель**: Исправить нарушение контракта `dialog.v1.schema.json` в `ai-dialog.mjs`, реальные `M/S` и `failedRepos` в `pr-release-gate.mjs`, несуществующий `getControlConfig()` в `todo-planner.mjs` и `backup-handover.mjs`, мёртвую проверку `confirmAction` в `todo-planner.mjs`, silent-success обработчики в UI и несогласованные поля/владение инструментов в `capabilities.json`, `spec-studio.mjs`, `workspace-picker.mjs` и `design-system.mjs`.

## Зона файлов

- `tasks/T-557-fix-contracts-and-module-wiring.md`
- `tasks/INDEX.md`
- `control-center/scripts/build-ui.mjs`
- `control-center/design-system/rules-slop.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/src/ui/views/ai-dialog-view.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/modules/todo-planner.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/workspace-picker.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/capabilities.json`
- `control-center/src/ui/views/mcp-installer-panel.mjs`
- `control-center/src/ui/views/create-project-view.mjs`
- `control-center/src/ui/views/workspace-picker-modal.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/app-todo-actions.mjs`
- `control-center/src/ui/views/improvement-journal-view.mjs`
- `control-center/test/wave2-live-dispatch.test.mjs`
- `control-center/test/commercial-ideas-radar.test.mjs`
- `control-center/test/backup-folder-picker.test.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`
- `control-center/test/dual-mode-ui.test.mjs`

## Критерии приёмки

- [x] `ai-dialog.mjs` формирует строго валидные по AJV объекты `contracts/dialog.v1.schema.json` для ответов ИИ и отдельный `schema_id: 'dialog.user.v1'` для сообщений владельца; `msg_id` содержит `crypto.randomBytes(3)`, `seq_in_thread = max(seq)+1`; `ai-dialog-view.mjs` поддерживает объектный и строковый `author` и честный empty-state при 0 провайдеров.
- [x] `pr-release-gate.mjs` возвращает реальные `mergeResultSha`/`suiteRunId` и `failedRepos` в `alerts`; `dual-mode-click-actions.mjs` передаёт их в `computeHbmsDigest`.
- [x] `todo-planner.mjs` и `backup-handover.mjs` вызывают реальный `readControlConfig()`; `todo-planner.mjs` убирает мёртвую проверку `confirmAction` (политика уже enforced в `tool-auth-policy.mjs`) и подтверждено интеграционным тестом с реальным `ControlConfigStore` + `ModuleRegistry`.
- [x] Закрыты silent-success обработчики в `mission-control.mjs`, `app-click-handler.mjs` (строго `<= 1500` LOC!), `mcp-installer-panel.mjs`, `app-todo-actions.mjs`, `improvement-journal-view.mjs`; исправлены `gitRemote.reason`, формат алертов `spec-studio`, `CR-NNN` ID, атомарность `save_to_local_kb`, `capabilities.json` и `design-system.mjs`.
- [x] `ds:check`, `ds:audit` 10.0/10, `build` (`1,199,589 B <= 1,386,677 B` за счёт `tree-shake-zod-locales`), `control-center test` (`452/452`), кросс-ревью Qoder `MiniMax-M4 max` и Hosted CI (при PR).
