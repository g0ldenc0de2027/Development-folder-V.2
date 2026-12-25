# T-544 — Zero-Shelfware Gate v2, Control Center UI/Desktop Parity & Audit Settlement (Wave 1)

## Goal
1. Upgrade `scripts/verify-no-shelfware.mjs` to v2:
   - Wire 1b: Directed script reachability graph (BFS from canonical roots & real callers, ignoring `--self-test`-only invocations so closed dead islands like `scripts/local-ci/*` are honestly detected).
   - Wire 6: MCP tool ↔ UI/CLI & `control-center/capabilities.json` parity (`modelOnlyTools` explicit opt-out).
   - Wire 7: Strict non-growing ratchet ceiling (`maxAllowedUnwired` in `config/shelfware-baseline.json`).
2. Close Control Center UI & `capabilities.json` wiring gaps:
   - Register all 12 missing MCP tools in `control-center/capabilities.json` (42/42 = 100%).
   - Commercial Ideas UI: wire `update_idea` (edit form) and `delete_idea` (confirm-gated delete).
   - Spec Studio UI: wire dry-run `lint_spec` and `check_worktree`.
   - Fleet UI: add `mimo-gateway-panel.mjs` wiring `app_mimo_desktop_gateway` (`contacts`, `talk`, `reply`, `report_event`) and mount it in `operations-views.mjs`.
   - Command Palette (`Ctrl+K`): add `DF Code Graph`, `MCP Fleet Installer`, `Журнал улучшений`, `Ночной аудит (Free)`, `Аудит спящих модулей`.
3. Desktop Host ↔ UI parity (`desktop/src/main.mjs` + `minimal-mode-view.mjs`):
   - Export `DESKTOP_ALLOWED_UI_TOOLS` and `DESKTOP_SUPPORTED_MINIMAL_TABS` inside `hostCapabilities`.
   - Hide unsupported Minimal tabs, sidebar shortcuts, and header buttons in Desktop mode so zero rendered UI controls trigger `403 DESKTOP_TOOL_NOT_ALLOWED`.
4. Add Red→Green regression tests for every wire and UI gap, pass `ds:audit 10/10`, cross-review with WorkBuddy `hy4.1-flash`, merge PR cleanly, and settle audit findings in the live Improvement Journal.

## Зона файлов
- `scripts/verify-no-shelfware.mjs`
- `config/shelfware-baseline.json`
- `control-center/capabilities.json`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/commercial-ideas-panel.mjs`
- `control-center/src/ui/views/spec-studio-view.mjs`
- `control-center/src/ui/views/mimo-gateway-panel.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/views/minimal-mode-view.mjs`
- `desktop/src/main.mjs`
- `control-center/test/no-shelfware-audit.test.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/commercial-ideas-radar.test.mjs`
- `control-center/test/spec-studio.test.mjs`
- `control-center/test/dual-mode-ui.test.mjs`
- `tasks/T-544-zero-shelfware-v2-ui-parity.md`
- `tasks/INDEX.md`

## Verification
- `npm --prefix control-center run ds:generate && npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit`
- `npm --prefix control-center run build`
- `npm --prefix control-center test`
- `npm --prefix desktop test`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `pwsh -NoProfile -File scripts/verify-architecture-budget.ps1`
- `pwsh -NoProfile -File scripts/quality-gate.ps1`

## Status
`done`
