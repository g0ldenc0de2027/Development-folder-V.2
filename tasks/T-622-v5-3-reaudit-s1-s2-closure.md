# T-622 — Wave V5-3 Re-Audit S1+S2 Remediation (IMP-0468..IMP-0475)

Статус: done

## Зона файлов

- `.github/workflows/v5-release-gate.yml`
- `control-center/design-system/validate.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/mcp-economy.mjs`
- `control-center/src/core/shared-kb-vault.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/v5-1-z2-001-visibility.test.mjs`
- `control-center/test/v5-2a-gates-honesty.test.mjs`
- `control-center/test/v5-2d-core-remediation.test.mjs`
- `scripts/install-control-center.ps1`
- `tasks/INDEX.md`
- `tasks/T-622-v5-3-reaudit-s1-s2-closure.md`
- `tests/desktop-installer-checks.ps1`

## TaskPacket

- **req_id:** V5-3, A3-ReAudit-Closure, IMP-0468..IMP-0475
- **mode:** solo
- **max_steps:** 35
- **max_retries:** 2
- **budget_usd:** 1.0
- **generator_model:** gemini-helium-high
- **evaluator_model:** none
- **skip_style:** true

## Приёмка

- **S1-01 (`IMP-0468`):** `createRetainedEvidenceStore` tags entries with `visibility`/`callerAudience` and enforces visibility filtering in `listResources` and `readResource` (`EVIDENCE_VISIBILITY_DENIED`). `mcp-server.mjs` passes `viewerAudience` / `_meta._appToken` / `toolVisibility`.
- **S1-02 (`IMP-0470`):** `scripts/install-control-center.ps1` backs up obsolete files, runs `Invoke-PostSwapIntegrityGate` inside the in-place rollback boundary, restores obsolete files on rollback, and preserves `$runDir` (`inplace-bak`) when rollback is incomplete or post-swap fails.
- **S2-01 (`IMP-0469`):** `control-center/design-system/validate.mjs` defines `HERE` via `fileURLToPath(import.meta.url)` so `loadContrastVerification()` works without `--contrast-report`.
- **S2-02 (`IMP-0471`):** `clearSharedKbBinding()` returns `vault: null, anchor: null` on corrupt `workspace-roots.json` instead of throwing `ReferenceError`.
- **S2-03 (`IMP-0472`):** `isPathInsideDir()` resolves nearest real path via `realpathSync.native` so junctions/symlinks cannot bypass the V5-0 `pluginRoot` SQLite ban.
- **S2-04 (`IMP-0473`):** `resolveWorkspaceRoots()` resolves `dataDir` via `explicit || DF_CONTROL_DATA_DIR || PLUGIN_DATA || DEFAULT_CONTROL_DATA_DIR` and never falls back to `pluginRoot`.
- **S2-05 (`IMP-0474`):** `discoverCandidateSharedKbVaults()` wires production `getWindowsVolumeIdentitySync` by default with per-drive caching and hyphen-insensitive serial comparison.
- **S2-06 (`IMP-0475`):** `.github/workflows/v5-release-gate.yml` installs and verifies the SHA-256-pinned PowerShell from `config/runtime-support.json` and runs all drill scripts via `& $pwshExecutable`.
