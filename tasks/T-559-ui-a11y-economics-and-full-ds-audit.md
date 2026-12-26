# T-559 — Wave 4: UI/UX Polish, WCAG 4.1.2, Economics, LOC Split & Full `ds:audit`

- **Статус**: `done`
- **Ветка**: `task/T-559-ui-a11y-economics-and-full-ds-audit`
- **Цель**: Исправить экономику/кэш (`usage-economics`, `token-craft-telemetry`, `multi-account-telemetry`, `cache-engine`); разделить `app.mjs` и `app-click-handler.mjs` ниже `1300` LOC; устранить UX/a11y-дефекты (WCAG 4.1.2, `✕`-кнопки, `role="dialog"`, `role="group"`, `Ctrl+K`, таймаут `transport.init()`, `boot().catch`, `.split-2`); убрать оставшиеся inline `style=` в `app.mjs`/`components.mjs`/`command-palette.mjs`; ужесточить `DS-SLOP-06` и расширить `ds:audit` на все UI-файлы с оценкой `10.0/10 [PREMIUM]`.

## Зона файлов

- `tasks/T-559-ui-a11y-economics-and-full-ds-audit.md`
- `tasks/INDEX.md`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/multi-account-telemetry.mjs`
- `control-center/src/core/cache-engine.mjs`
- `control-center/test/fleet-multiaccount-telemetry.test.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/test/dual-mode-ui.test.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/app-helpers.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/app-click-misc.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/components.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/src/ui/views/backup-folder-modal.mjs`
- `control-center/src/ui/views/df-studio-mcp-panel.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/local-kb-brain.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/src/ui/views/todo-view.mjs`
- `control-center/design-system/rules-slop.mjs`
- `control-center/package.json`

## Критерии приёмки

- [x] `usage-economics`, `token-craft-telemetry`, `multi-account-telemetry` и `cache-engine` исправлены и покрыты юнит-тестами (`21/21` в дефолтной TZ и `TZ=Asia/Tokyo`).
- [x] `app.mjs` (`1031` LOC) и `app-click-handler.mjs` (`1026` LOC) разделены строго `< 1300` LOC каждый; `Ctrl+K` (не сбрасывает открытые модалки), `backup-folder-modal`, таймаут `transport.init()` (abort только по таймауту), `boot().catch` retry, `.split-2`, `df-studio-mcp-panel` `paramsByTool` и `role="group"` исправлены.
- [x] Все 18 `✕`-кнопок заменены на `dfIcon('close', { size: 12 })` с `aria-label`, исправлены `role="dialog"` для ticket drawer, чекбоксы To-Do и кнопка «Отмена» в `newV2TaskModal`.
- [x] Удалены inline `style=` в `app.mjs`, `components.mjs`, `command-palette.mjs`; `renderToasts()` переведён на безопасный `textContent`; ужесточён `DS-SLOP-06` (`</\1>`); `ds:audit` расширен на 39 чистых UI-модулей (`10.0/10 [PREMIUM]`, `blockers: 0`).
- [x] `ds:check`, `ds:audit`, `build` (`1,206,247 B <= 1,386,677 B`), `control-center test` (`467/467`), `verify-architecture-budget.ps1`, кросс-ревью `qodercli`, `quality-gate.ps1` и Hosted CI (при PR).
