# T-388 — Harden DepsAudit SPDX coverage, signing v2, backup pinning/restore, KB inbox/sanitizer, CLI gate, and Oracle/MCP

Статус: in_progress

## Зона файлов

- `tasks/T-388-p2-core-signing-deps-kb-hardening.md`
- `scripts/df.ps1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/StudioSigning.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbSanitizer.psm1`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-deps-regressions.ps1`
- `tests/df-signing-checks.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/df-mcp-regressions.ps1`

## Приёмка

- `P2-01` (`DepsAudit.psm1`): `spdxLicenseGuard` distinguishes dependency-entry license coverage from root `package.json` license and reports `dependencyLicenseCoverage`.
- `P2-02` (`StudioSigning.psm1`, `StudioBackup.psm1`, `df.ps1`): v2 signature envelope binds `signer` (with v1 fallback), `backup verify/drill/restore/verify-sig` forward `-ExpectedKeyFingerprint` and `-RequirePinnedKey`, and `Restore-DfBackupArchive -Force` re-validates every destination path inside `$destDir`.
- `P2-03` (`KbIndex.psm1`, `KbSanitizer.psm1`): `Invoke-KbPromoteProposal` caps `proposalId <= 64` chars; `Test-KbInboxItem` supports `kind='promotion-proposal'`; `KbSanitizer` uses `IgnoreCase` for `ProjectDomain`.
- `P2-07` (`df.ps1`): `df gate -Full` executes against resolved `$ctx.ProjectRoot` and `Parse-CliTokens` rejects empty/whitespace option values with `DF_EMPTY_OPTION_VALUE`.
- `P2-08` (`StudioWorkflow.psm1`, `DfMcp.psm1`): `TestOracleAudit` removes declaration-only false assertions; `gate_run` verifies KB catalog schema/records/SHA-256 without writes.
