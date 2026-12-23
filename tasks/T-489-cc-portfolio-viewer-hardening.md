# T-489 — Harden Control Center mutation auth, portfolio lock/registry, and Project Viewer (CC-01, P01-P02, VIEW-01, VIEW-P2-1..2)

Статус: in_progress

## Зона файлов

- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/design-system/portfolio-registry.mjs`
- `control-center/design-system/synthesizer.mjs`
- `control-center/src/core/project-viewer-bridge.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `control-center/test/audit-t489.test.mjs`
- `tests/df-t489-cc-portfolio-viewer-checks.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-489-cc-portfolio-viewer-hardening.md`

## Приёмка

- CC-01: `control-center/src/modules/registry.mjs` включает `app_design_system_action` (`set_preferences`, `set_advisor_decision`) в `isMutatingInvocation` (проверка `_appToken` до обработчика); `set_preferences` в `design-system.mjs` сохраняет `advisorDecisions`.
- P01: `synthesizeConcepts()` не проглатывает ошибки повреждённого/переполненного/неподдерживаемого реестра портфолио (fail-closed по умолчанию или явный типизированный `partial`/`portfolioRegistryError`).
- P02: `withExclusiveFileLock` в `portfolio-registry.mjs` использует UUID token ownership, retry на Windows `EPERM`/`EBUSY`/`EACCES`, атомарный compare-before-unlink для stale-lock и освобождает lock только при совпадении собственного токена.
- VIEW-01: `project-viewer-bridge.mjs` адаптирует вложенную и плоскую схемы `/studio` в `lastStudio`, прокидывает необязательный `frame` в `fetchPeriod`/`fetchCard` (и из `project-analytics.mjs`) и корректно останавливает гидратированный PID при `stop()`/`start({ port })`.
- VIEW-P2-1: `scripts/project-viewer.html` исправляет сетку `<dl>` в `/studio` и `/project-sdd`, обновляет `/project-sdd` в цикле автообновления и локализует тепловую карту 24×7 и русские строки интерфейса через словарь i18n.
- VIEW-P2-2: `scripts/project-viewer.ps1` отклоняет `..` traversal и проверяет `Assert-PlainPath` / каноническое удержание путей для реестра, проектов, decisions, history и worklog.
- Проверка: `control-center` (`npm run ds:check`, `npm run build`, `npm test` вкл. `audit-t489.test.mjs`), `tests/project-viewer-regressions.ps1` (вкл. `tests/df-t489-cc-portfolio-viewer-checks.ps1`), `tests/project-viewer-ui-regressions.ps1`, `tests/df-design-regressions.ps1`, LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
