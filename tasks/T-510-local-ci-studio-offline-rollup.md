---
id: T-510
title: Rollup Local CI, Studio, offline kits, and CI Node pinning (13 PRs)
status: in_progress
owner: g0ldenc0de2027
---

## Цель
Консолидация 13 более старых Draft PR (`#413, #414, #417, #421, #422, #423, #425, #426, #427, #429, #430, #431, #441` / `T-466, T-467, T-470, T-474..T-476, T-478..T-480, T-482..T-484, T-494`) поверх `main` с сохранением всех инвариантов `T-502..T-508`, `T-472`, `T-496`, `merge_group`, `npm ci --ignore-scripts` и `verify-anti-fake-green.ps1`.

## Зона файлов
- `.github/workflows/quality-gate.yml`
- `.node-version`
- `docs/local-ci-dispatch.md`
- `docs/local-ci-factory.md`
- `docs/local-ci-offline.md`
- `docs/local-ci-studio.md`
- `docs/local-ci.md`
- `scripts/github/select-ci-node.ps1`
- `scripts/lib/FactoryCi.ps1`
- `scripts/local-ci/admission.mjs`
- `scripts/local-ci/center-runtime.mjs`
- `scripts/local-ci/center.html`
- `scripts/local-ci/center.mjs`
- `scripts/local-ci/control.mjs`
- `scripts/local-ci/dispatcher.mjs`
- `scripts/local-ci/install.mjs`
- `scripts/local-ci/offline-guest.mjs`
- `scripts/local-ci/offline-lifecycle.mjs`
- `scripts/local-ci/offline-matrix.mjs`
- `scripts/local-ci/offline-tools.mjs`
- `scripts/local-ci/offline.mjs`
- `scripts/local-ci/offline.test.mjs`
- `scripts/local-ci/operator-session.mjs`
- `scripts/local-ci/operator-session.test.mjs`
- `scripts/local-ci/runtime.test.mjs`
- `scripts/local-ci/studio.html`
- `scripts/local-ci/studio.mjs`
- `scripts/local-ci/studio.test.mjs`
- `scripts/local-ci/t494-local-ci-hardening.test.mjs`
- `scripts/local-ci/ubuntu-inputs.mjs`
- `scripts/local-ci/ubuntu-run.ps1`
- `scripts/local-ci/ubuntu/Dockerfile`
- `scripts/project-ci.ps1`
- `scripts/verify-ci-node.mjs`
- `tasks/T-466-studio-merge-result.md`
- `tasks/T-467-review-card.md`
- `tasks/T-470-ci-recovery.md`
- `tasks/T-474-verified-runs.md`
- `tasks/T-475-studio-input.md`
- `tasks/T-476-local-session.md`
- `tasks/T-478-node-ci.md`
- `tasks/T-479-linux-image.md`
- `tasks/T-480-ubuntu-worker.md`
- `tasks/T-482-center-sync.md`
- `tasks/T-483-offline-cleanup.md`
- `tasks/T-484-offline-layout.md`
- `tasks/T-494-local-ci-hardening.md`
- `tasks/T-510-local-ci-studio-offline-rollup.md`
- `tests/df-factory-ci-checks.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/local-ci-layout-smoke.ps1`
- `tests/local-ci-ubuntu-smoke.ps1`

## Критерии приёмки
- `node --test scripts/local-ci/*.test.mjs` — PASS
- `tests/df-architecture-checks.ps1`, `tests/df-anti-fake-green-checks.ps1`, `tests/quality-gate-regressions.ps1`, `tests/df-factory-regressions.ps1` — PASS
- Полный `verify-task-scope.ps1` и `quality-gate.ps1` — PASS
