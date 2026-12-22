# T-499 — Zero-Audit-Debt v2.1 (PR-B): Pure L1a Primitives, Historical Regressions & Anti-Fake-Green (G-04/G-05)

Статус: done

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/kernel-primitives.mjs`
- `control-center/test/historical-regressions.test.mjs`
- `scripts/quality-gate.ps1`
- `scripts/verify-anti-fake-green.ps1`
- `tasks/T-499-historical-regressions-anti-fake-green.md`
- `tests/df-anti-fake-green-checks.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- Добавлен строго zero-IO модуль `control-center/src/core/kernel-primitives.mjs` (`canonicalJsonHash`, `escapeCsvCell` / `formatCsvWithBom`, гибридный `createSafeClock`, `validateSafePathInput` / `isSubpathSafe`, `validateEnvAllowlist`, `validateCmdArgv`, `isBlockedSsrfHostOrIp`).
- Добавлен исполняемый набор `control-center/test/historical-regressions.test.mjs` (12 регрессий `HR-01`..`HR-12` с негативным контролем и позитивными кейсами).
- Добавлен `scripts/verify-anti-fake-green.ps1` (G-05 hygiene с allowlist против самострела + G-04 PowerShell AST против `Invoke-Expression`, `Add-Type`, `-EncodedCommand`, `[bool]`-параметров) и `tests/df-anti-fake-green-checks.ps1`.
