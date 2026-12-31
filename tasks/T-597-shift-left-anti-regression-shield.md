# T-597 — 6-Layer Shift-Left Anti-Regression Shield

- **Статус**: in_progress
- **Ветка**: `task/T-597-shift-left-anti-regression-shield`
- **Цель**: Внедрить 6-слойный Shift-Left щит против накопления ошибок в процессе работы: (1) ограничение `--test-timeout=60000` во всех 3 `package.json` и `scripts/quality-gate.ps1`; (2) быстрый pre-commit guard `scripts/verify-staged-shift-left.mjs` в `.githooks/pre-commit`; (3) Wire 8 (`semantic-core-wiring`) в `scripts/verify-no-shelfware.mjs` + удаление мёртвого импорта `writeJsonAtomic` в `control-center/src/modules/todo-planner.mjs`; (4) автоматический `Desktop ↔ Control Center Parity Gate` (`control-center/test/desktop-cc-parity.test.mjs`); (5) проверки дрейфа установленного плагина (`pluginSync`) и очереди `auto-calibrate` (`autoCalibrate`) в `df doctor`; (6) фиксация Shift-Left DoD в `AGENTS.md`.

## Зона файлов

- `.githooks/pre-commit`
- `AGENTS.md`
- `control-center/design-system/cdp-visual-gate.mjs`
- `control-center/package.json`
- `control-center/src/modules/todo-planner.mjs`
- `control-center/test/desktop-cc-parity.test.mjs`
- `control-center/test/no-shelfware-audit.test.mjs`
- `desktop/package.json`
- `orchestrator/package.json`
- `scripts/df.ps1`
- `scripts/lib/DfCliHelpers.psm1`
- `scripts/quality-gate.ps1`
- `scripts/verify-no-shelfware.mjs`
- `scripts/verify-staged-shift-left.mjs`
- `tasks/T-597-shift-left-anti-regression-shield.md`
- `tests/df-cli-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/t597-shift-left-guards-checks.ps1`
- `tests/task-worktree-regressions.ps1`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix desktop test`
- `npm --prefix orchestrator test`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `pwsh -NoLogo -NoProfile -File tests/t597-shift-left-guards-checks.ps1`
- `pwsh -NoLogo -NoProfile -File tests/df-cli-regressions.ps1`
- `pwsh -NoLogo -NoProfile -File tests/quality-gate-regressions.ps1`
- `pwsh -NoLogo -NoProfile -File tests/git-identity-regressions.ps1`
- `pwsh -NoLogo -NoProfile -File tests/git-object-secret-scan-regressions.ps1`
- `git ls-files --eol` (LF only) and `git diff --check`
