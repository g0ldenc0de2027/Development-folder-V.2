# T-603 — Wave S0 Anti-Theatre Fixes & DF Defect Immunity Engine (IMM-01..07)

- **Статус**: done
- **Ветка**: `task/T-603-wave-s0-anti-theatre-and-immunity-engine`
- **Цель**: Закрыть Wave S0 находки 7-ИИ A3-аудита (`DF-AUD-01/02/04/05/06/08/09/10/11`, `IMP-0307..0317`) и внедрить единый zero-dependency антирецидивный гейт **`scripts/df-defect-immunity.mjs` (`IMM-01..07`)**, встроенный в `quality-gate.ps1`, `verify-staged-shift-left.mjs` и `tests/df-defect-immunity-checks.ps1`.

## Зона файлов

- `.githooks/pre-push`
- `.github/workflows/quality-gate.yml`
- `config/audit-registry.json`
- `config/capability-map.json`
- `config/test-oracle-baseline.json`
- `control-center/design-system/visual-gate.mjs`
- `control-center/package.json`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/test/audit-t490.test.mjs`
- `control-center/test/design-studio-v3-wave2.test.mjs`
- `control-center/test/design-system.test.mjs`
- `control-center/test/t596-wave-wiring-ui-desktop.test.mjs`
- `control-center/test/t603-wave-s0-and-immunity.test.mjs`
- `desktop/src/workspace-runtime.mjs`
- `desktop/test/desktop.test.mjs`
- `orchestrator/test/audit-t485-arbiter.test.mjs`
- `orchestrator/test/diagnostics.test.mjs`
- `orchestrator/test/orch-conformance-28.test.mjs`
- `scripts/df-defect-immunity.mjs`
- `scripts/quality-gate.ps1`
- `scripts/security-watch.ps1`
- `scripts/verify-audit-registry.ps1`
- `scripts/verify-diff-checkwash.mjs`
- `scripts/verify-staged-shift-left.mjs`
- `scripts/verify-test-oracles.mjs`
- `tasks/INDEX.md`
- `tasks/T-594-p0-security-arbiter-core-fixes.md`
- `tasks/T-597-shift-left-anti-regression-shield.md`
- `tasks/T-598-p0-installer-doctor-mcp-hooks.md`
- `tasks/T-599-anti-theatre-waves-kb-pricing-security.md`
- `tasks/T-600-ui-xss-desktop-parity-arbiter-logs.md`
- `tasks/T-601-styles-css-design-system-audit.md`
- `tasks/T-602-wire8-parent-dead-imports-orch-cli.md`
- `tasks/T-603-wave-s0-anti-theatre-and-immunity-engine.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-defect-immunity-checks.ps1`
- `tests/df-design-regressions.ps1`
- `tests/df-desk-checks.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix orchestrator test`
- `npm --prefix desktop test`
- `node scripts/df-defect-immunity.mjs --self-test && node scripts/df-defect-immunity.mjs --repo-root . --mode block --active-task T-603`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-test-oracles.mjs --self-test && node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `node scripts/verify-diff-checkwash.mjs --self-test`
- `pwsh -NoProfile -File scripts/verify-audit-registry.ps1`
- `pwsh -NoProfile -File tests/df-defect-immunity-checks.ps1`
- `git diff --check && git ls-files --eol`
