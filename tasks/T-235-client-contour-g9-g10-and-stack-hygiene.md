# T-235 — Optional Client Contour, G7/G9/G10 Handover Separation, Zero Claims Guard, and Stack Hygiene

Статус: done

## Зона файлов

- `tasks/T-235-client-contour-g9-g10-and-stack-hygiene.md`
- `config/project-profiles.json`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/df.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-profile-regressions.ps1`
- `tests/df-handover-regressions.ps1`

## Приёмка

- В `scripts/lib/ProjectFactory.psm1` и `df new` добавлен опциональный `-ClientContour` (ADR-04: `client/SOW.md`, `client/offer.md`, `client/change-order.md`, `client/acceptance-act.md` создаются только при передаче флага; внутренние проекты остаются без client-контура) и инжектятся env-переменные гигиены (`PYTHONDONTWRITEBYTECODE`, `GOWORK`, `DOTNET_CLI_TELEMETRY_OPTOUT`).
- В `config/project-profiles.json` зафиксированы `windowsEnvHygiene`, `daemonCleanupHints` и `unsupportedTargets` (`iOS -> BLOCKED_ON_WINDOWS`).
- В `scripts/lib/ProjectHandover.psm1` и `df handover` закреплено формальное разделение `G7 (Merge) != G9 (Release Authorization) != G10 (Customer Acceptance Act по точному SHA-256 пакета)` и добавлен `Test-DfDeliveryClaimsGuard` (fail-closed при несовпадении package/commit SHA, `NOT_COVERED`, открытых `P0/P1` без `waiver`).
- Регрессионные наборы `tests/df-factory-regressions.ps1`, `tests/df-profile-regressions.ps1`, `tests/df-handover-regressions.ps1`, `tests/df-cli-regressions.ps1`, `tests/df-mcp-regressions.ps1` и аудит области/worktree проходят без ошибок.
