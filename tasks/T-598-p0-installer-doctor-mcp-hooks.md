# T-598 — P0 Installer Atomic Swap, Honest Doctor Checks, MCP Session Binding & IJ DB Isolation

- **Статус**: in_progress
- **Ветка**: `task/T-598-p0-installer-doctor-mcp-hooks`
- **Цель**: Исправить критические P0/P1/P2 замечания A3-аудита (`DF-A3-01`, `DF-A3-02`, `DF-A3-09`, `DF-A3-10`, `DF-A3-11`, `DF-A3-19`, `DF-A3-20`, `DF-A3-25`): (1) `scripts/install-control-center.ps1` — cross-process `Mutex`, `[IO.Directory]::Move` вместо `Move-Item -Force`, изолированный `DF_CONTROL_DATA_DIR` для `npm test`, сбор `$shippedPaths` после сборки/тестов, фикс мёртвого pre-install drift check и обязательная post-swap SHA-256 верификация с автооткатом; (2) `scripts/df.ps1` — честный `pluginSync` с полной проверкой SHA-256/отсутствия `staging/`/`hooks.json`, честный `autoCalibrate` (`pass=false` при `pendingCount > 0` или ошибке чтения) и `df mcp manifest` с `-CallerProjectId`/`-CallerRole`; (3) `scripts/df-mcp.ps1` авто-биндинг `CallerProjectId` из паспорта при пропуске флага; (4) `scripts/lib/DfMcpToolCall.ps1` `-and` → `-or` для `orch_*`/`design_*`; (5) `openImprovementJournalStore` запрещает fallback в `pluginRoot`/`cwd`; (6) `control-center/capabilities.json` добавляет `packageVersion: "1.0.0"`.

## Зона файлов

- `control-center/capabilities.json`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/t586-wave0-1-economy.test.mjs`
- `scripts/df-mcp.ps1`
- `scripts/df.ps1`
- `scripts/install-control-center.ps1`
- `scripts/lib/DfMcpToolCall.ps1`
- `tasks/T-598-p0-installer-doctor-mcp-hooks.md`
- `tests/design-preview-contract.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/t597-shift-left-guards-checks.ps1`
- `tests/t598-installer-doctor-mcp-checks.ps1`

## Проверка

- `pwsh -NoLogo -NoProfile -File tests/t598-installer-doctor-mcp-checks.ps1`
- `pwsh -NoLogo -NoProfile -File tests/t597-shift-left-guards-checks.ps1`
- `pwsh -NoLogo -NoProfile -File tests/df-mcp-regressions.ps1`
- `pwsh -NoLogo -NoProfile -File tests/df-cli-regressions.ps1`
- `npm --prefix control-center test`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `git ls-files --eol` and `git diff --check`
