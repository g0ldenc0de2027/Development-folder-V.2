# T-620 — V5 CI Lane 2/3 Hardening, Installer Self-Parent Guard & Wave R3 Polish

Статус: done

## Зона файлов

- `.github/workflows/v5-nightly.yml`
- `.github/workflows/v5-release-gate.yml`
- `config/remediation-debt-register.json`
- `config/shelfware-baseline.json`
- `control-center/package.json`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/shelfware-audit-bridge.mjs`
- `control-center/src/core/usage-receipts.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app-helpers.mjs`
- `control-center/test/t620-wave-r3-polish.test.mjs`
- `scripts/install-control-center.ps1`
- `scripts/lib/DfCliHelpers.psm1`
- `scripts/lib/GitIdentity.psm1`
- `tasks/INDEX.md`
- `tasks/T-620-v5-ci-hardening-and-wave-r3-polish.md`
- `tests/desktop-installer-checks.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-workflow-checks.ps1`

## TaskPacket

- **req_id:** R3, Block-A-CI, Block-C, Block-D2
- **mode:** pair
- **max_steps:** 60
- **max_retries:** 2
- **budget_usd:** 3.0
- **generator_model:** gemini-helium-high
- **evaluator_model:** gpt-6.3-astra
- **skip_style:** true

## Приёмка

- `v5-release-gate.yml` builds UI (`ds:generate && build`) before `verify-desktop-ui-live-canary.mjs` and passes `-DelegatedToCiShards` with `-SkipRegressionSuites` so Lane 3 executes honestly without failing on `INCOMPLETE`.
- `v5-nightly.yml` passes `--timeout-ms 30000` to `verify-targeted-mutation.mjs` to eliminate `state-machine.mjs` inconclusive timeouts on `windows-2025`.
- `scripts/install-control-center.ps1` excludes its own ancestor PID chain (`$ancestorPids`) in `Get-PluginLockingProcesses` so calling the installer from a shell mentioning the plugin directory never self-locks.
- `control-center/src/core/shelfware-audit-bridge.mjs` raises `execFileAsync` timeout from `15s` to `45s` to eliminate `T-543 run_nightly_audit` staging CPU contention timeouts.
- Duplicate `Invoke-CleanGit` removed from `scripts/lib/DfCliHelpers.psm1` (-53 LOC); single canonical implementation lives in `scripts/lib/GitIdentity.psm1` with `[Alias('WorkingDirectory')]` on `-RepositoryRoot`, verified by `tests/df-workflow-checks.ps1`.
- `readModelOnlyTools` wires `capabilities.json` `modelOnlyTools` in `mcp-server.mjs` and enables `DF_MCP_RETAIN_EVIDENCE` safely by default (`!== '0'`).
- `createUiDebounce` debounces the 7 full-render search/filter inputs in `control-center/src/ui/app-helpers.mjs` without touching `app.mjs`.
- `buildGenAiOtelSpan` emits OTel GenAI Semantic Convention attributes and `runFleetPrompt` attaches `usageReceipt` + `otelSpan`, lowering the shelfware ratchet `testOnlyUnreferencedExports` from `26` to `25`.
