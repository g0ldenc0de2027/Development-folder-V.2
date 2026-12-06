# T-257 — Harden release signing, handover claims, spec converge, deps audit, and df CLI

Статус: done

## Зона файлов

- `scripts/df.ps1`
- `scripts/lib/StudioSigning.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/DfMcp.psm1`
- `control-center/.npmrc`
- `contracts/orch.evidence.v1.schema.json`
- `contracts/orch.result.v1.schema.json`
- `contracts/orch.review.v1.schema.json`
- `contracts/orch.task.v1.schema.json`
- `config/process-workflows.json`
- `config/capability-map.json`
- `tests/df-cli-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-signing-checks.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tasks/T-257-harden-release-signing-cli.md`

## Приёмка

- `StudioSigning.psm1`: принудительная проверка NIST P-256 (`1.2.840.10045.3.1.7`, `KeySize=256`), owner-only ACL на сгенерированном приватном ключе, запрет генерации ключей внутри каталога бэкапов без `-AllowBackupDirectory`, fail-closed при `-RequirePinnedKey`.
- `ProjectHandover.psm1`: привязка `VerifyClaims` к `-PolicyManifestPath` и подписанным G9/G10 артефактам, обязательный `-ArchivePath` в `-Strict`/`-ClientContour`, positive allowlist для `SaaS` (`Test-HandoverSaasAllowedPath`), fail-closed `RequirePinnedKey` для `UNSIGNED`.
- `SpecEngine.psm1` и `DfMcp.psm1`: проброс `-TrustedApprovalKeysPath` в `df gate -Lifecycle` и MCP `lifecycle_status`, верификация отчётов/digest по `EV-ID` в `Invoke-DfSpecConverge` + `-Strict` fail-closed, проверка типа `servers` (`IList`) в `Invoke-DfContractAudit`.
- `DepsAudit.psm1` и `control-center/.npmrc`: скан вложенных `package.json` (`control-center/package.json`), игнорирование `spdxLicenseAllowlist` из `.etalon.json` в пользу control plane (`-SpdxLicenseAllowlist` / `-ControlPlanePolicyPath`), детерминированный SBOM timestamp (`SOURCE_DATE_EPOCH` / `git log -1` / Unix epoch).
- `scripts/df.ps1`: защита `-BaseRef` (`A-01`, `DF_GC_INVALID_BASEREF`, `--end-of-options`), `fetchExitCode` и fail-closed `baseSync` в `df doctor -Release`, честный `depsAudit` статус, проброс handover/spec/lifecycle флагов, UTF-8 `Write-OutputResult`, изолированный `df gate -Full`, парсер `**Статус:**`, rollback `task new`, `[int]` в `pr status`, case-insensitive `-ProjectRoot` в `kb doctor`.
- Контракты `contracts/orch.*.v1.schema.json` (hex pattern на SHA/digest) и синхронизация `humanGates` в `config/process-workflows.json`.
- Все регрессии (`df-signing-checks`, `df-handover-regressions`, `df-spec-checks`, `df-deps-regressions`, `df-cli-regressions`, `df-mcp-regressions`, `df-workflow-checks`, `df-e2e-blackbox-regressions`), `df doctor -Release -Json` и `scripts/quality-gate.ps1` -> `PASS`.
