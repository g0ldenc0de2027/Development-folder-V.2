# T-589 — Wave 4: Anti-Theatre Evals, CI Aggregator, Design Studio Craft & Widget State Machine

- **Статус**: done
- **Ветка**: `task/T-589-wave4-evals-ci-design-studio-ui`
- **Цель**: Внедрить Wave 4 (анти-театр проверок, CI и Design Studio / Desktop UI): FP discipline бенчмарк с 7 safe-trap и 3 real-vuln кейсами, historical negative-control детектор, ratcheting baseline helper (рост + stale allowances) и fail-closed CI агрегатор точного набора ключей (`DF-CAL-08`, `DF-CAL-13`, `DF-REL-04`, `DF-REL-19`, `IMP-0217`, `IMP-0241`), изолированный TEMP-гигиена wrapper (`DF-REL-23`), OKLCH calm-colour budget, privacy-clean `320px` reflow checker, семантический компаратор элементов `data-name` и purpose-aware линт токенов (`DF-UI-07`, `DF-UI-09`, `IMP-0212`), а также дискриминированную state machine виджетов с single-flight и jittered exponential backoff (`IMP-0226`).

## Зона файлов

- `.github/workflows/quality-gate.yml`
- `config/pure-l1a-manifest.json`
- `control-center/design-system/validate.mjs`
- `control-center/package.json`
- `control-center/src/core/anti-theatre-evals.mjs`
- `control-center/src/core/design-studio-craft.mjs`
- `control-center/src/core/widget-state-machine.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/test/t589-wave4-quality-ui.test.mjs`
- `scripts/verify-test-temp-hygiene.mjs`
- `tasks/INDEX.md`
- `tasks/T-589-wave4-evals-ci-design-studio-ui.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit`
- `npm --prefix control-center run build && npm --prefix control-center test`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-test-temp-hygiene.mjs --selftest`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
