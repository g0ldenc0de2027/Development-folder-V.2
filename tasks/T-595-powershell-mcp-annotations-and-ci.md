# T-595 — MCP readOnlyHint Annotations, PowerShell P1 Fixes & CI Hardening

Статус: in_progress

## Цель
Устранить P1-дефекты PowerShell/CLI/CI, выявленные аудитом A3 (2026-12-30), и добавить обязательные MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) во все 41 инструмент `df-studio` и во все инструменты `control-center` MCP.

## Зона файлов
- `control-center/src/modules/registry.mjs`
- `control-center/src/server/mcp-server.mjs`
- `scripts/github/configure-local.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/KbIndexFederation.ps1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/StudioSigning.psm1`
- `scripts/quality-gate.ps1`
- `tasks/T-595-powershell-mcp-annotations-and-ci.md`
- `tests/df-cli-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/t595-cli-mcp-signing-checks.ps1`

## Приёмка
- Все 41 инструмент `DfMcp.psm1` и все инструменты `control-center/src/server/mcp-server.mjs` возвращают корректные boolean `annotations`.
- `df gate -LocalCi` корректно пробрасывает аргументы в `studio.mjs`, `offline-matrix.mjs`, `install.mjs` и возвращает ненулевой exit code при `status = 'incomplete'`.
- `StudioSigning.psm1` защищён от коллизий `-OutPath` и тихой перезаписи без `-Force` с атомарной записью.
- `ProjectFactory.psm1`, `KbIndexFederation.ps1`, `SpecEngine.psm1`, `configure-local.ps1`, `quality-gate.ps1` проходят регрессионные тесты.
- `tests/t595-cli-mcp-signing-checks.ps1`, `tests/df-mcp-regressions.ps1`, `tests/df-cli-regressions.ps1`, `tests/df-signing-checks.ps1`, `tests/df-spec-checks.ps1`, `control-center` verify и `pre-push` `quality-gate` зелёные.
