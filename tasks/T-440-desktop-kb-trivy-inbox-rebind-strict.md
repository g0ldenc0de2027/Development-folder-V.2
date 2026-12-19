# T-440 — Desktop kb:search, REBIND_VAULT UI, DF_REQUIRE_SHARED_KB, optional Trivy/Syft, and Shared KB Inbox triage UI

Статус: merged

## Зона файлов

- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `control-center/scripts/build-ui.mjs`
- `control-center/src/core/shared-kb-inbox.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `scripts/lib/DepsVulnScanner.ps1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/df.ps1`
- `scripts/lib/KbIndexFederation.ps1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/DfCliCommands.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tasks/T-440-desktop-kb-trivy-inbox-rebind-strict.md`
- `tasks/INDEX.md`

## Приёмка

- `desktop/src/main.mjs`: `kb:search` searches a validated `.kb-vault.json` + `knowledge/catalog.json` Shared KB (`sharedKbRoot` or `dataRoot/workspace-roots.json`), exposes `sharedKb` summary in `/api/diagnostics` without leaking the vault path, and preserves `R-060` (`501 KB_SEARCH_NOT_IMPLEMENTED`) when unconfigured or invalid.
- `control-center`: adds `shared-kb-inbox.mjs` (`listSharedKbInboxItems`, `triageSharedKbInboxItem`, `runSharedKbRebind`), wires `vault_rebind`, `inbox_list`, and `inbox_triage` in `knowledge-base.mjs`, renders `REBIND_VAULT` button and pending inbox triage card in `shared-kb-gate.mjs` / `engineering-views.mjs`, and handles clicks above `cem-toggle` in `app-click-handler.mjs`.
- `scripts/lib/KbIndexFederation.ps1`, `KbIndex.psm1`, `DfCliCommands.ps1`: adds `Assert-KbSharedRequired` and `-RequireSharedKb` / `DF_REQUIRE_SHARED_KB=1` fail-closed mode throwing `KB_SHARED_REQUIRED_UNAVAILABLE`.
- `scripts/lib/DepsVulnScanner.ps1`, `DepsAudit.psm1`, `df.ps1`: adds opt-in `-ScanVulnerabilities` offline Trivy scan and Syft status helper; default remains deterministic `NOT_COVERED` and `NOT_COVERED` never reports overall `pass`.
- All code files remain `< 1500` LOC (`ratchetCount: 1`), and desktop, control-center, architecture, deps, and KB2 tests pass.
