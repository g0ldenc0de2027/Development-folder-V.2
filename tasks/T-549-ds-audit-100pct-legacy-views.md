# T-549 — 100% DF Design Studio 10/10 PREMIUM Coverage (15 Legacy UI Views)

- **Статус**: `done`
- **Ветка**: `task/T-549-ds-audit-100pct-legacy-views`
- **Цель**: Мигрировать оставшиеся 15 legacy-view файлов в `control-center/src/ui/views/` под строгие правила DF Design Engine v3.0 (`10.0/10 [PREMIUM]`, `0` блокеров, `0` находок), перевести все 30/30 рендер-представлений в `npm run ds:audit`, заменить 284 inline `style=` и эмодзи в контролах на компактные токенизированные CSS-утилиты / `dfIcon()` / SVG-примитивы, уменьшив `dist/app.html` с хорошим запасом под потолком `AT-DS-11`.

## Зона файлов

- `tasks/T-549-ds-audit-100pct-legacy-views.md`
- `tasks/INDEX.md`
- `control-center/package.json`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/components.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/src/ui/views/analytics-views.mjs`
- `control-center/src/ui/views/todo-view.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/src/ui/views/local-kb-brain.mjs`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/src/ui/views/fleet-analytics.mjs`
- `control-center/src/ui/views/exception-queue.mjs`
- `control-center/src/ui/views/swarm-board.mjs`
- `control-center/src/ui/views/operator-desk-view.mjs`
- `control-center/src/ui/views/operations-telemetry-panels.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/src/ui/views/skills-rules.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/test/fleet-multiaccount-telemetry.test.mjs`
- `control-center/test/design-system.test.mjs`

## Критерии приёмки

- [x] Все 30/30 рендер-представлений в `control-center/src/ui/views/` включены в `ds:audit` и проходят с `10.0/10 [PREMIUM] (blockers: 0, findings: 0)`.
- [x] Ноль inline `style=` во всех 15 legacy-view; динамические прогресс-бары/стеки/точки заменены на SVG/CSS без потери доступности и точности.
- [x] `operations-views.mjs` остаётся `<= 1500` LOC; все файлы проходят `verify-architecture-budget.ps1`.
- [x] `dist/app.html` меньше базового `1,386,655 B` (`1,386,604 B`, запас под `AT-DS-11` вырос с `22 B` до `73 B`).
- [x] Все тесты `control-center`, `desktop`, `NO-SHELFWARE=PASS`, кросс-ревью WorkBuddy `hy4.1-flash` (`NO P0/P1 DEFECTS`) и `AT-DS-08` зелёные.
