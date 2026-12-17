# T-414 — Integrate 10 verified Control Center plan/snapshot/status fixes from T-339 (T-328..T-335, T-337, T-338)

Статус: merged

## Зона файлов

- `tasks/T-414-integrate-control-center-hardening-from-t339.md`
- `tasks/INDEX.md`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/project-lifecycle.mjs`
- `control-center/src/core/project-viewer-bridge.mjs`
- `control-center/src/core/task-card-status.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/analytics-views.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- Перенесены и согласованы с инвариантами `main` (`R-025`/`T-306`, `R-026`/`T-304`) доработки Control Center из `.worktrees/T-339` (`T-329..T-335`, `T-337`, `T-338`; `T-328`, `T-336` и `scripts/df.ps1` из `T-339` уже на `main`).
- Выполнена двусторонняя согласованная интеграция: сохранены `selectStoredPlan`, C3-инварианты `R-025`, границы сценариев/дат `R-026` и раздельные `writeBlocked`/`readById` привязки Viewer, добавлены `withFileLock`, `sourceRoots`/`localViewerSourceName`, оптимистичная блокировка `planVersion`/`PLAN_CONFLICT`, `readViewerCost`/`readViewerProgress`, единый парсер `task-card-status.mjs` и индикация за пределами превью `blockedByStatus`/`partial`.
- Перенесены и адаптированы регрессионные тесты `T-329..T-335`, `T-337`, `T-338`; полный набор `control-center` (`235/235`), `ds:check`, `build` и `verify-task-scope.ps1` проходят со статусом PASS.
