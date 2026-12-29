# T-583 — DF Studio Desktop full Control Center parity, live KB/Workspace/Token Watch & deep polish

- **Статус**: done
- **Ветка**: `task/T-583-desktop-full-parity-and-polish`
- **Цель**: Подключить в `DF Studio Desktop` полноценный движок `DF Control Center` (`19` модулей, `48+` инструментов), единые живые контракты общей БЗ (`0. OBSIDIAN`) и локальной `KB2`, `Workspace Picker`, автономный `Token Watch`, `hubRoot`, живой `ARBITER` (`<v2Root>/.work/arbiter/runtime.sqlite`), безопасный `/api/desktop/open-file`, ускорить опрос адаптеров/телеметрии и закрыть найденные гонки, баги и шероховатости.

## Зона файлов

- `.github/workflows/quality-gate.yml`
- `control-center/src/core/adapters.mjs`
- `control-center/src/core/df-runner.mjs`
- `control-center/src/core/shared-kb-vault.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/engine-factory.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app-helpers.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/token-watch-app.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/local-kb-brain.mjs`
- `control-center/src/ui/views/minimal-mode-view.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/test/dual-mode-ui.test.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `control-center/test/t579-token-watch.test.mjs`
- `desktop/src/desktop-extras.mjs`
- `desktop/src/full-engine-runtime.mjs`
- `desktop/src/kb-runtime.mjs`
- `desktop/src/lite-readers.mjs`
- `desktop/src/main.mjs`
- `desktop/src/workspace-runtime.mjs`
- `desktop/test/desktop.test.mjs`
- `scripts/build-desktop-installer.ps1`
- `scripts/lib/DesktopSfxStub.psm1`
- `tasks/INDEX.md`
- `tasks/T-583-desktop-full-parity-and-polish.md`
- `tests/desktop-installer-checks.ps1`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit` → `10.0/10 [PREMIUM] (blockers: 0)`
- `npm --prefix control-center test` → `557/557 pass`
- `npm --prefix desktop run check && npm --prefix desktop test` → `25/25 pass`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-guard-reachability.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
- `pwsh -NoLogo -NoProfile -File tests/df-t493-desktop-readiness-checks.ps1`
- `pwsh -NoLogo -NoProfile -File tests/desktop-installer-checks.ps1`
