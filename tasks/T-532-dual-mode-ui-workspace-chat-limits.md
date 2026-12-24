# T-532 — dual-mode UI, live fleet discovery, Create Project + GitHub binding & Design Studio

Статус: done

## Зона файлов

- `control-center/capabilities.json`
- `control-center/design-system/dual-mode.dna.json`
- `control-center/design-system/dual-mode.uispec.json`
- `control-center/package.json`
- `control-center/pricing-catalog.json`
- `control-center/providers-catalog.json`
- `control-center/scripts/build-ui.mjs`
- `control-center/scripts/snapshot-antigravity-models.mjs`
- `control-center/src/core/adapters.mjs`
- `control-center/src/core/adapters/cli-providers.mjs`
- `control-center/src/core/adapters/ide-providers.mjs`
- `control-center/src/core/adapters/primary-providers.mjs`
- `control-center/src/core/adapters/shared.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/multi-account-telemetry.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/projects-factory.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/modules/workspace-picker.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/df-icons.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/ai-dialog-view.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/src/ui/views/create-project-view.mjs`
- `control-center/src/ui/views/design-studio-quick-modal.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/src/ui/views/fleet-limit-alerts.mjs`
- `control-center/src/ui/views/minimal-mode-view.mjs`
- `control-center/src/ui/views/workspace-picker-modal.mjs`
- `control-center/test/contract-schema-parity.test.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/test/cross-ide-handoff.test.mjs`
- `control-center/test/crossmem-intelligence.test.mjs`
- `control-center/test/design-system.test.mjs`
- `control-center/test/dual-mode-ui.test.mjs`
- `control-center/test/fleet-multiaccount-telemetry.test.mjs`
- `control-center/test/operator-desk-wave2.test.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `scripts/install-control-center.ps1`
- `tasks/INDEX.md`
- `tasks/T-532-dual-mode-ui-workspace-chat-limits.md`

## Приёмка

- Dual-Mode UI (`Минимальный` и `Расширенный` режимы) с переключением без потери контекста, единым окном выбора/создания папки проекта, чатом с ИИ (`dialog.v1`) и глобальной лентой лимитов/подписок ИИ.
- Полноценная интеграция **DF Design Studio v2.0**: контракты `dual-mode.dna.json` и `dual-mode.uispec.json` (7-pass валидация), векторные иконки `df-stroke-24` (`df-icons.mjs`), быстрый оверлей «Студия», авто-запись `.df-design-dna.json` при создании проекта; `npm run ds:check && npm run ds:audit` — `10.0/10 [PREMIUM] (blockers: 0)`.
- Живое обнаружение моделей и квот по всем 14 провайдерам флота: кнопка `Обновить ИИ`, ручной выбор модели, раздельные часовые (`5ч`) и недельные (`7д`) лимиты с детектом узкого места, контроль окончания подписок, отображение имени аккаунта и утилита снимка `snapshot-antigravity-models.mjs`.
- Единый экран **«Создать проект»** с привязкой GitHub-репозитория к каждому проекту (`owner/repo` / URL, `git init` + `origin`, `.df-project-meta.json`, `spec/BRIEF.md`), доступный в 1 клик в обоих режимах (верхняя шапка, боковое меню, `Ctrl+K`, ссылка из `projects-factory`).
- Исправлен staging `ERR_MODULE_NOT_FOUND` (перевод 5 тестов на `DF_CONTROL_V2_ROOT` + усиленный классовый гейт `T-524`), убрано предупреждение `npm_config_python` в `install-control-center.ps1`.
- Выдержан бюджет архитектуры (`<= 1500` LOC): `extractAdapterAccountName` вынесен в `multi-account-telemetry.mjs` (`telemetry-collector.mjs`: 1495 LOC), dual-mode обработчики вынесены в `dual-mode-click-actions.mjs` (`app-click-handler.mjs` и `app.mjs` оба `<= 1500` LOC).
- Пройдены `verify-architecture-budget.ps1`, `ze-ratchet.mjs --check`, `df task index -Write && -Check` и полный `npm --prefix control-center run verify`.
