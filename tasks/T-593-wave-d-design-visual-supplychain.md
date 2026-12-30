# T-593 — Wave D: DTCG Color Lint, Visual Diff Snapshot & Supply-Chain Audit Policy

- **Статус**: done
- **Ветка**: `task/T-593-wave-d-design-visual-supplychain`
- **Цель**: Внедрить Wave 7 / Волна D (clean-room реализации): валидатор DTCG composite color-токенов по 16 цветовым пространствам, запрет `hex8`/invalid `alpha`, отдельное выявление `ERR_MISSING_ALIAS_TARGET` и `ERR_ALIAS_CYCLE`, линтинг физических CSS-свойств в пользу логических (`DF-UI-26`, `DF-UI-27`, `AP-105`), структурированный visual diff (`LayoutShift` + `WordChange`) с иммутабельным `ignored` снимком и блокировкой раннего пропуска без проверенного 64-hex SHA-256 `artifactDigest` (`DF-UI-28`, `DF-CAL-31`, `AP-106`), а также `resolveCallAnalysisMaturityStates` (`disabled: ['all']` перекрывает дефолты) и fail-closed `aggregateSupplyChainAudit` с `ERR_OSV_API_FAILED`, сохранением `rawLicenses`, `waivedReason`/`markAsUsed` и консервативным отображением uncalled CVE в experimental-экосистемах (`DF-REL-38`, `DF-REL-39`, `AP-108`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/design-system/validate.mjs`
- `control-center/package.json`
- `control-center/src/core/design-studio-craft.mjs`
- `control-center/src/core/wave-d-supply-chain-audit.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/test/t593-wave-d-design-visual-supplychain.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-593-wave-d-design-visual-supplychain.md`

## Проверка

- `npm --prefix control-center run ds:generate && npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build`
- `node --test control-center/test/t593-wave-d-design-visual-supplychain.test.mjs control-center/test/architecture-guards.test.mjs control-center/test/no-shelfware-audit.test.mjs`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
