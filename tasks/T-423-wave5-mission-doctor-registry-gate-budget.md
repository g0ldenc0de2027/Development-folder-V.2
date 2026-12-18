# T-423 — Wave 5: Mission Control Doctor Hardening, Quality-Gate Registry & Architecture Budget Ratchet, Live Pilot Drill

Статус: merged

## Зона файлов

- `tasks/T-423-wave5-mission-doctor-registry-gate-budget.md`
- `tasks/INDEX.md`
- `config/architecture-budget.json`
- `scripts/verify-architecture-budget.ps1`
- `scripts/quality-gate.ps1`
- `control-center/src/modules/mission-control.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`
- `tests/df-architecture-checks.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `Mission Control Doctor` (`control-center/src/modules/mission-control.mjs`, `audit-wave4-regressions.test.mjs`): `app_run_doctor` запускает `df doctor -Json` с таймаутом 30 с, парсит структурированный статус, проверяет JSON-целостность `knowledge/catalog.json` и `rules/policy-lock.json` (fail-closed при битом JSON) и добавляет живые проверки `studio_registry` и `studio_readiness`.
- `Architecture LOC Budget Ratchet` (`config/architecture-budget.json`, `scripts/verify-architecture-budget.ps1`, `tests/df-architecture-checks.ps1`): фиксирует пороговый потолок (`actual + ~80 LOC`) для 16 текущих монолитов (>= 1 500 LOC) и жёсткий предел `1 500 LOC` для новых исходных файлов (`ARCHITECTURE_BUDGET_EXCEEDED`), не допуская бесконтрольного роста.
- `Quality Gate Wiring` (`scripts/quality-gate.ps1`, `tests/df-docs-and-gc-regressions.ps1`): интегрирует прямой прогон `verify-studio-registry.ps1` и `verify-architecture-budget.ps1` в обязательный `quality-gate` и покрывает `tests/df-architecture-checks.ps1`.
- `Live Pilot E2E Drill`: сквозной прогон нового проекта `ts-web + py-api` (`df new` → `df spec lint -Json` pass → `df deps audit -Json`) и парной оценки `evaluatePairedContextRuns` (30 реальных прогонов -> `ELIGIBLE_FOR_AUTONOMY`; потеря ограничений -> `REJECT_CONSTRAINT_LOSS`) во внешнем временном каталоге с подтверждённой очисткой.
- Подтверждено локально и в hosted CI: `control-center` (`ds:generate`, `ds:check`, `build`, `npm test`), `quality-gate.ps1`, `verify-task-scope.ps1 -TaskId T-423`, `task-worktree-audit.ps1 -Mode Audit` и `df task audit -HostedEvidence`.
