# Development Folder V3 (Studio OS) User Guide

Complete English reference guide per Rule 16 covering the unified `df` CLI, `df-mcp` Control Plane server, `df new` project factory, `df handover` client delivery engine, `df backup` verification, `df deps audit` supply-chain guard, and `project-viewer` Command Center UI.

## 1. Installation

- **Supported Host:** Windows 11 x64 (`26H2` build `26300`, `ge_release`) as defined in `config/runtime-support.json`.
- **Required Toolchain:** `PowerShell 7.6 LTS` (`>= 7.6.10`), `Git for Windows`, and `GitHub CLI (gh)`. Audit binaries (`actionlint`, `gitleaks`) are pinned by SHA-256 in `config/security/tools.json`. For `control-center/`, `orchestrator/`, and `desktop/`, `Node.js >= 22.13.0` (recommended `24.x`) and `npm >= 10.0.0` are required.
- **Embedded Database:** Windows built-in `winsqlite3.dll` with FTS5 enabled (ships natively with Windows 11, no extra runtime needed).
- **Initialize Local Worktree Policy:** Inside any fresh clone or linked task worktree run:

```powershell
pwsh -NoProfile -File scripts/github/configure-local.ps1
```

## 2. First Launch

1. Validate runtime, worktree hygiene, and local knowledge base integrity in a single call:

```powershell
pwsh -NoProfile -File scripts/df.ps1 doctor -Json
```

2. Build the Dual-KB 2.0 `SQLite FTS5` index and confirm `status: ready`:

```powershell
pwsh -NoProfile -File scripts/df.ps1 kb index
```

3. Start the local Command Center UI (`project-viewer`):

```powershell
pwsh -NoProfile -File scripts/df.ps1 viewer start -RegistryPath "<path-to-registry.json>" -Port 8765
```

4. End-to-End Quickstart `Lite` (requirements -> API -> test -> ZIP -> clean-room UAT verify, `DF-30`):

```powershell
# Step 1: scaffold Lite/C1 service and run initial structural gates + Test-Oracle
pwsh -NoProfile -File scripts/df.ps1 new -Name my-lite-api -Destination "<out-projects>" -Profiles go-service,ts-web -Tier C1 -RiskProfile Lite
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Spec -RiskProfile Lite
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Intake -RiskProfile Lite
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Contract -Strict
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Oracle -Strict

# Step 2: add spec/acceptance/fr-001.feature (@FR-001 @NFR-001 and @negative), scaffold tests, and complete the red/green TDD loop
pwsh -NoProfile -File scripts/df.ps1 spec scaffold-tests -ProjectRoot "<out-projects>\my-lite-api" -Stack go-service
# Replace the scaffolded TODO checks with real assertions (GET /health, @negative GET /unknown), run `go test ./...`, and pass strict Oracle:
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Oracle -Strict

# Step 3: commit tests, bind the exact tested HEAD SHA + PASS in plan/traceability.csv as a second commit, then export and verify ZIP
git -C "<out-projects>\my-lite-api" add spec/acceptance tests cmd; git -C "<out-projects>\my-lite-api" commit -m "test: verified acceptance"
# Record FR-001 and NFR-001 rows in plan/traceability.csv pointing to the tested commit SHA, commit plan/traceability.csv, then run:
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -SpecConverge -Strict
pwsh -NoProfile -File scripts/df.ps1 handover -ProjectRoot "<out-projects>\my-lite-api" -OutDir "<handover-out>" -DeliveryMode CodeTransfer -IncludeUat -CleanRoomVerify
pwsh -NoProfile -File scripts/df.ps1 handover -VerifyArchive "<handover-out>\my-lite-api-handover.zip" -DeliveryMode CodeTransfer -RequireSbom -RequireUat -Json
```

## 3. CLI Features and Commands

Unified entrypoint: `scripts/df.ps1` (or `scripts/df.cmd`). Every command supports structured `-Json` output.

- `df help` — The [capability map](../config/capability-map.json#L10) lists 22 top-level commands (including `df design` and `df desk`/`ask`/`approve`). The [T-270 guide dated 7 December 2026](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/21e4815d494373e3612371c34c16c71c9214a874/docs/studio-v3-guide.en.md#L63) said it “lists all 17 supported commands (`df help -Json`).”
- `df version` — prints CLI version, PowerShell version, active `HEAD`, branch, and repository metadata.
- `df doctor` — runs 6 baseline health checks (`runtime`, `worktreeAudit`, `kbDoctor`, `kbCheck`, `longPaths`, `templateFeedback`), `-Deep` Studio diagnostics (10 checks, adding `mcpSmoke`, `depsAudit`, `agentsSync`, `baseSync`), or `df doctor -Release` 15-check release readiness verification (adding `versionParity`, `changelogEntry`, `guidesParity`, `kbReleaseReady`, `baseSync`, `nodeRuntime`).
- `df task` — manages isolated linked task worktrees and orchestration packets:
  - `df task new -TaskId T-NNN -Slug <slug> [-Title <text>] [-DryRun] [-Json]`
  - `df task list [-Json]` — `count` includes all Git records. The table shows `registered = bare + workingDirs + missing`; `workingDirs` includes directories with `unknown` state when `git status` fails. In JSON, only `state=clean` or `dirty` means `statusChecked=true`. For compatibility, `bare` keeps `clean=true` without a status check; `missing` and `unknown` return `clean=false`.
  - `df task scope -TaskId T-NNN [-BaseRef origin/main]`
  - `df task sync [-BaseRef origin/main] [-Json]` — checks drift against the target `base` branch before PR publication.
  - `df task audit`
  - `df task packet -TaskId T-NNN [-RiskProfile Lite|Standard|Full] [-NdaLevel <lvl>] [-ProviderClass local|private-cloud|public-cloud] [-IncludeManualRelay] [-Json]` — validates path boundaries, trust-handoff `deny_set`, A3 envelope context, `max_rework <= 2`, Review Independence, and OWASP Agentic `ASI01–ASI10` controls across `P1–P12` (`specification workflows`).
  - `df task index [-Write] [-DryRun] [-Json]` — generates and verifies the `tasks/INDEX.md` registry.
  - `df task gc [-BaseRef origin/main] [-DryRun] [-IncludeMergedWorktrees] [-Json]` — safely deletes merged `task/*` branches (`git branch -d`, or `-D` when patch-equivalent via `git cherry`) while protecting active/dirty worktrees, unmerged branches, and quarantine (`config/worktree-quarantine.json`); `-IncludeMergedWorktrees` also removes clean merged linked worktrees.
- `df kb` — interacts with Dual-KB 2.0 (`check`, `search` with `-Offset`/`-IncludeDraft`, `get`, `context -Ids`, `doctor` with `federation`/`inboxPending` diagnostics, `index` with O(1) SHA cache, `recall`, `graph`, `reflect`, `radar`, `brief`, `accept`, `capture`, `promote`, `inbox list|show|validate|reject`, `capabilities`, `ingest`), including federated recall against the shared KB (`df kb recall -Query <text> -IncludeShared [-RequireSharedKb] [-SharedRoot <dir>]` and `DF_REQUIRE_SHARED_KB=1` mode for `recall`/`promote`/`doctor`, `Shared KB Gate`, and `workspace-roots.json` in `${PLUGIN_DATA}`), fail-closed promotion proposals into the shared KB inbox (`df kb promote -RecordId <id> [-SharedRoot <dir>] [-Audience portfolio|internal]`, plus UI promote in Control Center), safe offline multi-format ingest (`df kb capabilities -Json`, `df kb ingest -Path <file> [-DryRun] [-Json]` for Tier A and Tier B `.docx`/`.pdf` with zip-bomb, XXE, and active PDF refusal), and shared inbox triage (`kb_inbox.py list|validate|accept|reject`). Current snapshot (2026-12-23): **40** accepted local records (`knowledge/catalog.json`, Schema 2) and **59** canonical records in the portable shared KB (`0. OBSIDIAN/knowledge/catalog.json`, Schema 2).
- `df gate` — runs verification, SDD specification checks, and AI safety gates:
  - `df gate -Quick` for sub-5s PowerShell AST, JSON manifest validation, `kb check`, and live `df mcp smoke`;
  - `df gate -Spec [-Strict] [-RiskProfile Lite|Standard|Full]`, `df gate -SpecConverge`, `df gate -Intake [-Strict]`, `df gate -Contract [-Strict]`, `df gate -Lifecycle [-TargetState <state>]`, `df gate -Capabilities`, `df gate -HighTrust` — `SpecEngine.psm1` linting (EARS, MoSCoW+RFC2119, structured `N/A`, Gherkin `@ID`, ADR-02 `Test-DfS2AutoBreaker`, OpenAPI 3.x + RFC 9457, `plan/traceability.csv`, human gates `G4/Merge(G7)/G6/G9/G10`), adapter capability routing, and local `HIGH_TRUST_CHANGE` detector.
  - `df gate -Oracle [-Strict]` and `df gate -AgenticSbom` — Test-Oracle anti-cheat audit (PowerShell AST check, `ORACLE_WEAK_ASSERTION`, skips, tautologies) and Agentic SBOM inventory (`AGENTS.md`, adapters, `contracts/orch.*.v1`, `capabilityRegistry`, `P1–P12`, MCP).
  - `df gate -PushSize` for the 10 MiB / 40 MiB push-size and forbidden-artifact verifier `scripts/verify-push-size.ps1`, `df gate -Full` for the complete `quality-gate.ps1` suite.
- `df spec` — specification linting, convergence audit, context budget manifest (`df spec context-pack -BudgetTokens <n> [-TaskId T-NNN]`), and Oracle-safe Gherkin test skeleton scaffolding (`df spec lint`, `df spec converge`, `df spec scaffold-tests -Stack ts-web|go-service|py-api [-DryRun] [-Force] [-Json]`).
- `df pr` — inspects GitHub PR state, verifies account/merge safeguards, and runs merge preflight (`df pr status -Number <N>`, `df pr preflight -Number <N> -HeadSha <sha> -BaseSha <sha> -MergeResultSha <sha> -RunId <id>`, `df pr safeguards [-Json]`).
- `df viewer` — controls the local dashboard (`df viewer start -RegistryPath <file> -Port 8765`, `df viewer sync -RegistryPath <file>`).
- `df mcp` — The [capability map](../config/capability-map.json#L38) lists **41** tools (**30** core, **4** orchestrator `orch_*` extensions, and **7** `design_*` tools). The [catalog breakdown (historical 34-tool snapshot)](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/41cc886c0e8b9ce6ee1c1252a79478beaae3d0b0/spec/%D0%A1%D0%9E%D0%A1%D0%A2%D0%9E%D0%AF%D0%9D%D0%98%D0%95.md#L104) is 30 core tools and 4 orchestrator extensions. FR-011 requires the 30 core tools. All 4 `orch_*` extensions and 7 `design_*` tools remain in the catalog. Existing catalog checks require all **41** tools; this clarification does not change those checks. Catalog size does not measure `smoke` test coverage. The [T-270 guide dated 7 December 2026](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/21e4815d494373e3612371c34c16c71c9214a874/docs/studio-v3-guide.en.md#L84) said it “runs the stdio JSON-RPC 2.0 Control Plane server (`df mcp start`, `df mcp manifest -Json` for IDE registration, `df mcp smoke -Json` for live stdio verification of all `30` tools: `project_brief`, `kb_recall`, `kb_graph`, `kb_capture_draft`, `task_get_context`, `gate_run`, `task_list`, `deps_audit`, `profile_list`, `handover_preview`, `doctor_report`, `backup_verify`, `profiles_catalog`, `project_scaffold_preview`, `task_gc_preview`, `agents_sync_preview`, `deps_sbom`, `kb_promote_preview`, `artifact_verify_signature`, `kb_ingest_capabilities`, `spec_lint`, `spec_converge`, `lifecycle_status`, `task_packet_preview`, `test_oracle_audit`, `agentic_sbom`, `handover_cleanroom_verify`, `intake_audit`, `contract_audit`, `spec_scaffold_tests_preview`).”
- `df agents` — generates thin AI adapter entrypoints while auditing the 200-line root `AGENTS.md` budget and nested `**/AGENTS.md` files (`df agents sync [-OutDir <dir>] [-DryRun] [-Json]` writes `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/00-core.mdc`).
- `df new` — scaffolds isolated polyglot product repositories:
  - `df new -ListProfiles -Json` — lists all 9 stack profiles (`ts-web`, `py-api`, `py-data`, `go-service`, `flutter-app`, `docker-infra`, `rust-service`, `dotnet-api`, `db-stack`), `C1/C2/C3` tiers, and NDA levels.
  - `df new -Name <name> -Destination <dir> -Profiles ts-web,py-api -Tier C2 -RiskProfile Lite|Standard|Full -NdaLevel strict-local-only [-ClientName <client>] [-ClientContour] [-StartDate YYYY-MM-DD] [-PlannedTasks <n>] [-PlannedHours <h>] [-HoursPerDay <h>] [-WorkDaysPerWeek 5|6|7] [-RateRub <n>] [-PlannedAiUsd <usd>] [-RiskBufferPct <pct>] [-DryRun] [-Json]` creates a scaffold with the EARS specification `spec/spec.md`, the initial `plan/project-plan.json`, the `spec/delivery-brief.md` summary and Walking Skeleton CI. HTTP profiles add OpenAPI 3.1 + RFC 9457. With `-ClientContour`, the scaffold also includes `client/{SOW,offer,change-order,acceptance-act}.md` templates.
    - **Lite.** The factory does not generate an intake questionnaire or protocol. Passing `df gate -ProjectRoot "<project>" -Intake -RiskProfile Lite` on a fresh scaffold does not mean the client has answered questions or accepted the work.
    - **Standard and Full.** The factory adds `intake/protocol.md`, `intake/questions.md`, `intake/assumptions.md`, `spec/glossary.md`, Gherkin scenarios, `plan/traceability.csv`, `.github/PULL_REQUEST_TEMPLATE.md` and `.github/ISSUE_TEMPLATE/`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/constitution.md` and ADR-0001. The initial check reports `INTAKE_PROTOCOL_EMPTY` and 12 questions marked `OPEN` with answers `Pending`. This is expected, not a creation failure. Record confirmed facts separately from interpretations and assumptions, enter the answers you receive and rerun the check with the same risk profile.
  - For a newly generated `.df-template-origin.json`, `templateCommitSha` is the template HEAD at creation (`templateCommitState: available`), not the first commit of the new project. For `available`, the running factory, selected template and Git worktree must have the same root. The bytes of `df.ps1`, ProjectFactory, KbIndex and the profiles catalog must match that revision. Mixed sources, changed inputs, incomplete copies and exports without Git keep the v1 sentinel of 40 zeroes and `templateCommitState: unavailable`. This sentinel is not a verified origin. An upgrade checks the selected files against the commit: the original managed paths for a scaffold, including additional managed files for a full clone. A working copy that differs from that commit may still supply an eligible update, but does not certify a revision. Cloning and stamping use the same check. Before replacement, the upgrade verifies staged file hashes against its plan. If source changes trigger `TEMPLATE_SOURCE_CHANGED`, run the preview again. Existing passports are not retroactively restamped.
- `df handover` — exports and clean-room verifies a sanitized client delivery archive through a same-volume temporary `staging` directory (leaving target `OutDir` free of partial files on failure), using the tracked tree by default for Git projects (`Export-DfHandoverPack` supports `-CommitSha`, `-TrackedOnly`, `-AllowUntracked`, `-Allowlist`, `-IncludeSourceInSaaS`), with CycloneDX 1.5 `sbom.cdx.json`, `HANDOVER-MANIFEST.json` provenance, UAT/Release Notes/`RETIRED-CHECKLIST.md`, `-DeliveryMode CodeTransfer|SaaS` (SaaS allowlist excludes `src/`, `scripts/`, `app/`, `lib/`, and source extensions), formal `G7 != G9 != G10` separation (`G9-RELEASE-AUTH.md` + `G10-ACCEPTANCE-ACT.md` under `-ClientContour`), Zero Unverified Delivery Claims Guard (`df handover -VerifyClaims -ClaimsJsonPath <json>`), and detached ECDSA P-256 `.sig.json` signature (`RequirePinnedKey` supported):
  - **Source.** In a Git project, `sourceMode: git-tree` identifies the tracked tree at `commitSha`. An ordinary export outside Git (`sourceMode: filesystem`, `commitSha: null`) is a file snapshot, not a release. The `sourceNotice` in the result and manifest, and the note in the dossier, disclose that no Git commit is verified. Export alone does not authorize a release or prove acceptance, even for a Git project.
  - `df handover -OutDir <dir> [-ProjectRoot <dir>] [-DeliveryMode CodeTransfer|SaaS] [-ClientContour] [-IncludeUat] [-IncludeReleaseNotes] [-IncludeRetiredChecklist] [-CleanRoomVerify] [-SigningKeyPath <pem>] [-Signer <name>] [-SkipSbom] [-MaxFileBytes <n>] [-DryRun] [-Json]`
  - `df handover -VerifyArchive <zip> [-PublicKeyPath <pem>] [-DeliveryMode CodeTransfer|SaaS] [-RequireSbom] [-RequireUat] [-RequireRunbooks] [-Json]` — isolated clean-room verification with streaming SHA-256 and ZIP-bomb guards (`MaxEntries`, `MaxTotalUncompressedBytes`, `MaxEntryBytes`, `MaxCompressionRatio`).
  - `Test-DfCleanRoomHandover` & `HANDOVER-MANIFEST.json` separate 4 independent states: `archiveIntact` (`VERIFIED|FAIL|NOT_RUN`), `signatureVerified` (`PINNED_TRUSTED|CRYPTO_VALID_UNPINNED|SIGNED_UNVERIFIED|UNSIGNED|FAIL`), `deployed` (`NOT_RUN`), and `uatPassed` (`NOT_RUN`). **`VerifyArchive` never claims `deployed=true` or `uatPassed=true`, and an unverified signature is never marked `PINNED_TRUSTED`.**
- `df backup` — creates (with optional `-IncludeInbox` and zip-bomb compression-ratio guards), restore-drills, signs with ECDSA P-256, and verifies SHA-256 attested Studio Control Plane backups:
  - `df backup run -OutDir <dir> [-ExtraPaths <csv>] [-IncludeInbox] [-SigningKeyPath <pem>] [-Signer <name>] [-DryRun] [-Json]`
  - `df backup verify -ArchivePath <zip> [-PublicKeyPath <pem>] [-Json]`
  - `df backup drill [-ProjectRoot <dir>] [-Json]`
  - `df backup keygen -OutDir <dir> [-Name <stem>] [-Force] [-Json]`
  - `df backup sign -ArtifactPath <file> -PrivateKeyPath <pem> [-Signer <name>] [-Json]`
  - `df backup verify-sig -ArtifactPath <file> [-SignaturePath <sig.json>] [-PublicKeyPath <pem>] [-Json]`
- `df deps` — runs offline supply-chain checks across all 9 stacks (`df deps audit [-ProjectRoot <dir>] [-Tier C1|C2|C3] [-SarifOutPath <file>] [-Json]`, including `DEPS_DB_FLOATING_IMAGE` and host-path-free SARIF 2.1.0 L2 output) and generates deterministic CycloneDX 1.5 JSON SBOMs with PURL/OCI components (`df deps sbom [-ProjectRoot <dir>] [-OutPath <file>] [-Json]`).
- `df profile` — manages multi-client Git identity and NDA profile vault entries (`df profile list|add|show|apply|remove -VaultPath <json>`).
- `df template` — tracks and delivers upstream improvements to the Development Folder template itself from copied workspaces back into the canonical template (`TemplateFeedback.psm1`):
  - `df template clone -Destination <dir> [-InitGit] [-LinkTemplate] [-DryRun] [-Json]` — creates a clean isolated template copy with `.df-template-origin.json` and `TEMPLATE-IMPROVEMENTS.md`;
  - `df template stamp [-TemplateRoot <dir>] [-FromCurrent] [-DryRun] [-Json]` — stamps or refreshes `.df-template-origin.json` on an existing workspace;
  - `df template diff [-Json]` — detects drift on managed template-layer files separately from product code;
  - `df template capture -Title <text> -Category <cat> -Problem <text> -Solution <text> [-Severity p0|p1|p2|p3] [-Files <csv>] [-Verification <semicolon-sep>] [-IncludePatch] [-DryRun] [-Json]` — validates through the fail-closed sanitizer and records the improvement in `TEMPLATE-IMPROVEMENTS.md` and `data/template-feedback/outbox/`;
  - `df template push [-TemplateRoot <dir>] [-Id <IMP-...>] [-DryRun] [-Json]` — delivers unsent proposals directly to `<TemplateRoot>/data/template-inbox/pending/`;
  - `df template export -OutPath <file.zip> [-IncludePushed] [-SigningKeyPath <pem>] [-Signer <name>] [-DryRun] [-Json]` — packages unsent proposals into a portable `.zip` + `.sha256.json` (plus optional ECDSA P-256 `.sig.json` signature) for offline/cross-machine transfer;
  - `df template inbox list|show|validate|import|accept|reject` — triages incoming proposals inside the canonical template (`import -BundlePath <zip> [-PublicKeyPath <pem>] [-ExpectedKeyFingerprint <sha256>] [-RequirePinnedKey]`, `accept -Id <IMP-...> [-TaskId T-NNN]`, `reject -Id <IMP-...> -Reason <text>`);
  - `df template check-updates [-TemplateRoot <dir>] [-Json]` — compares managed workspace files against the canonical template (`fastForward`, `newInTemplate`, `conflicts`, `localOnlyModified`);
  - `df template upgrade [-TemplateRoot <dir>] [-Force] [-DryRun] [-Json]` — applies safe template updates with a local rollback snapshot and fail-closed conflict abort;
  - `df template rollback -BackupId <id> [-DryRun] [-Json]` — restores managed workspace files to a pre-upgrade snapshot.
- `df orch` — manages the ARBITER multi-agent SQLite WAL ledger and deterministic state machine (`orchestrator/`):
  - `df orch init [-DbPath <file.sqlite>] [-ImportScoreboard <json>] [-Json]` — initializes the SQLite WAL ledger (`.work/arbiter/runtime.sqlite` by default, refusing cloud-synced directories) with optional scoreboard import;
  - `df orch status|lease-info [-DbPath <file.sqlite>] [-Json]` — reports active waves, tasks, running assignments, coordinator lease state, and event chain health;
  - `df orch events [-TaskId <T-NNN>] [-Limit <n>] [-DbPath <file.sqlite>] [-Json]` — lists ledger audit events;
  - `df orch verify-chain [-DbPath <file.sqlite>] [-Json]` — verifies the SHA-256 hash chain over `events` and fails closed on tampering;
  - `df orch stats [-Provider <id>] [-Model <id>] [-Channel <CLI|API|IDE_RELAY|LOCAL>] [-OnlyGreen] [-DbPath <file.sqlite>] [-Json]` — inspects per-model telemetry, token/cache economics, and `GREEN`/`RED` dispatch eligibility;
  - `df orch reconcile [-BootId <id>] [-DbPath <file.sqlite>] [-Json]` — reconciles orphaned `STARTING`/`RUNNING` runs after a crash or reboot (`QUEUED` or `NEEDS_OWNER`).
- `df design` — automated DF Design Engine v2.0 (`DesignEngine.psm1`):
  - `df design tokens [-Mode check|build] [-Target tailwind-v4|ts|flutter|xaml|cli|variables|all] [-OutDir <dir>] [-Json]` — validates and compiles 3-layer W3C DTCG OKLCH tokens with unrounded WCAG 2.2 AA (`0.04045`) + APCA `Lc` gates;
  - `df design synthesize [-ProjectId <id>] [-Domain <text>] [-IdentityMode bespoke|family|utility-lite] [-Json]` — offline synthesis of 3 contrasting `Design DNA` concepts for Gate `G4` enforcing `Portfolio Fingerprint < 0.35`;
  - `df design themes [-Json]` — lists all 18 certified `multi-accent` schemes (9 accents × 2 themes per Rule 7);
  - `df design catalog -Query <text> [-Json]` — offline BM25 search across 8 archetypes and 7 UI playbooks;
  - `df design audit [-ProjectRoot <dir>] [-Strict] [-SarifOutPath <file>] [-Json]` and `df gate -Design [-Strict] [-SarifOutPath <file>]` — runs `DS-SLOP-01..20` checks and emits SARIF 2.1.0 L2.
- `df desk` — manages DF Studio Desk file-first dialog threads (`df.dialog.v0` inside local non-Git, non-cloud-sync `dataRoot`), two-tier AI roster (`ai-roster.json`), pre-dispatch Dual-KB 2.0 recall, Exchange queue bridge, 90-day TTL purge, and clean Git summary export (`OperatorDesk.psm1`):
  - `df desk init [-DataRoot <dir>] [-Force] [-Json]`
  - `df desk roster list|enable|disable|lead|add|set [-DataRoot <dir>] [-AgentId <id>] [-Json]`
  - `df desk new -Title <text> [-Intent <intent>] [-DispatchMode <mode>] [-TaskId T-NNN] [-DataRoot <dir>] [-ProjectRoot <dir>] [-Json]`
  - `df desk list|read [-ThreadId <id>] [-DataRoot <dir>] [-Json]`
  - `df desk dispatch -ThreadId <id> (-Prompt <text>|-PromptFile <file>) [-Agents <csv>] [-Preset <id>] [-AllEnabled] [-DispatchMode <mode>] [-LeadAgentId <id>] [-QuorumMin <n>] [-ExchangeRoot <dir>] [-SharedKbRoot <dir>] [-IncludeManualRelay] [-AllowRedactedManualRelay] [-DryRun] [-Json]`
  - `df desk collect|synthesize -ThreadId <id> [-AgentId <id>] [-QuorumMin <n>] [-ForceQuorum] [-Json]`
  - `df desk export -ThreadId <id> -TaskId T-NNN [-DryRun] [-Json]` — exports only final synthesis and gate decisions (`6A`).
  - `df desk purge [-Mode manual|auto] [-TtlDays 90] [-ThreadId <id>] [-Archive] [-DryRun] [-Json]`
  - `df desk status [-DataRoot <dir>] [-ExchangeRoot <dir>] [-HubRoot <dir>] [-OwnerDecisionsPath <file>] [-Json]`
- `df ask` — records an operator question or message into a Studio Desk thread (`-ThreadId <id>`, `-Text <text>` or `-TextFile <file>`, `-ClientMessageId <id>`, `-ExpectedVersion <n>`, defaulting to read-only `question` without creating a branch, `worktree`, or `permit`).
- `df approve` — records an idempotent owner gate decision (`-ThreadId <id>`, `-GateType DISPATCH|SCOPE_EXPAND|G4_SPEC|G7_MERGE|G9_RELEASE|G10_UAT|POLICY_ADMIN|KILL_SWITCH`, `-Decision APPROVED|REJECTED|NEEDS_REWORK`, `-OperationKey <key>`, `-TargetSha256 <sha>`, `-ConfirmStep2`, `-Rationale <text>`).

## 4. Configuration

- **Stack Profiles & Quality Tiers:** declared in `config/project-profiles.json` (`tiers`: `C1` >= `70%`, `C2` >= `80%`, `C3` >= `90%` test coverage; `ndaLevels`: `public`, `private-cloud-ai-ok`, `strict-local-only`; `windowsEnvHygiene` and `unsupportedTargets`: `iOS -> BLOCKED_ON_WINDOWS`).
- **Local KB Cache Directory (`.index/`):** `.index/` (`kb.sqlite`, `shared-*.sqlite`, SQLite WAL/SHM journals) holds rebuildable local search indexes, is gitignored, excluded from `df handover`, and rebuilt anytime via `df kb index` (stop running `df-mcp` and `project-viewer` instances before manual `.index/` cleanup).
- **Project Passport (`.etalon.json`) & Day-1 Plan (`plan/project-plan.json`):** stores `projectId`, `name`, `tier`, `ndaLevel`, `profiles`, and initial schedule/budget baseline; automatically discovered and two-way synced by **DF Control Center** (`5` top groups / `15` vertical views, Day-1 lifecycle/cost dashboard, Day/Week/Month/All charts, and automatic discovery of `Projects/*`).
- **Command Center UI (`scripts/project-viewer.html`):**
  - Rule 7 provides three theme modes (`system|light|dark`) and nine accents (`blue..teal`): 27 settings (3 × 9). The `system` mode follows the light or dark theme of the OS, so there are 18 distinct color combinations (2 × 9). Design Token contrast is at least `4.5:1` (WCAG 2.2 AA, including `.heat-3`/`.heat-4` via `--vel-heat-ink`). The interface also supports `.vel-bar:focus-visible`, `aria-live="polite"`, `role="group"`/`role="button"`/`aria-pressed`, and `prefers-reduced-motion`.
  - Provides full 10-locale Rule 15 localization (`ru`, `en`, `zh-Hans`, `hi`, `es`, `ar` `rtl` with `<bdi>` wrapping + `dir="ltr"` bidi isolation and chronological LTR charts, `fr`, `bn`, `pt-BR`, `de`; 87 keys × 10 locales = 870 strings), `OAR` (`<= 8m` target / `> 20m` alert), `CALIBRATING (n < 15)` badge, `60-85%` review corridor, Exception Queue priority + `why` derivation, `Dry-Run / Preview` clarity, the protected `GET /studio`, `GET /studio-kb`, and `GET /project-sdd?project=<id>` endpoints, plus visibility-aware auto-refresh (`Off / 30s / 60s`).

## 5. Errors and Recovery

- `TASK-SCOPE=FAIL`: modified files fall outside `## Зона файлов` in `tasks/T-NNN*.md`; revert unrelated files or update the task scope card.
- `WORKTREE_AUDIT_*`: dirty sibling worktree or misconfigured worktree Git identity; run `df task audit` and re-run `scripts/github/configure-local.ps1` inside the affected worktree.
- `KB2_INVALID_PATH` / `KB2_REPARSE_POINT`: fail-closed refusal of UNC network paths, Win32 device paths, or reparse points (junctions/symlinks); pass a direct local drive path.
- `HANDOVER_SECRET_DETECTED:<file>` / `HANDOVER_OUTDIR_INSIDE_SOURCE` / `CLEANROOM_SAAS_SOURCE_LEAK` / `CLEANROOM_ZIP_BOMB`: handover export blocked due to a leaked secret/key pattern in source files, destination placed inside source root, source leakage under `DeliveryMode=SaaS`, or exceeded ZIP extraction limits (`maxEntries`, `maxEntryBytes`, `maxTotalUncompressedBytes`, `maxCompressionRatio`); on build or `CleanRoomVerify` failure, staging promotion is cancelled.
- `BACKUP_ARCHIVE_SHA_MISMATCH` / `BACKUP_ZIP_SLIP_DETECTED` / `SIGNING_PINNED_KEY_REQUIRED` / `SIGNING_*`: backup archive digest mismatch, path traversal entry, failed or unpinned ECDSA P-256 signature verification (`SIGNING_FINGERPRINT_MISMATCH`, `SIGNING_KEY_MISMATCH`), or key generation attempted inside a Git repository (`SIGNING_KEY_INSIDE_REPO`); keep private keys outside repositories and verify the signed artifact.
- `KB_INGEST_*`: fail-closed offline ingest refusal on `.docx` zip-bombs or DTD/XXE (`KB_INGEST_ZIP_BOMB` / `KB_INGEST_XML_UNSAFE`), active `.pdf` triggers (`KB_INGEST_PDF_ACTIVE_CONTENT`), detected secrets (`KB2_POSSIBLE_SECRET`), or unsupported Tier C/D binaries (`KB_INGEST_UNSUPPORTED_FORMAT`).
- `MCP_NDA_EGRESS_BLOCKED` / `MCP_CRON_WRITE_FORBIDDEN`: `df-mcp` refused cloud egress on a `strict-local-only` project or blocked a direct write from background `cron`.

## 6. Privacy and NDA

- **Strict Local Perimeter (`strict-local-only`):** `df-mcp` denies any tool call requesting `cloudEgress: true`; `df kb recall` and `df kb graph` isolate knowledge by `projectId` and `audience`.
- **Sanitized Client Handover (`df handover`):** automatically strips `.git`, `.worktrees`, `.index`, `.env*`, keys (`*.pem`, `*.key`), local databases (`*.sqlite*`), internal agent prompt shims (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`), and studio internals (`project-viewer.*`, `ProjectCbrFx.psm1`).
- **Dependency Quarantine (`df deps audit` & `df deps sbom`):** enforces `.npmrc` 7-day release quarantine (`minimum-release-age >= 10080`, `save-exact=true`), lockfile presence, pinned versions and container tags across all 9 stacks (`ts-web`, `py-api`, `py-data`, `go-service`, `flutter-app`, `docker-infra`, `rust-service`, `dotnet-api`, `db-stack`), non-root / non-`:latest` `Dockerfile` rules, and offline CycloneDX 1.5 SBOM export with PURL/OCI identifiers.

## 7. Support and Verification

Run full local verification before publishing or approving a pull request merge:

```powershell
pwsh -NoProfile -File scripts/df.ps1 gate -Full
pwsh -NoProfile -File scripts/df.ps1 task scope -TaskId T-NNN
pwsh -NoProfile -File scripts/df.ps1 pr preflight -Number <N> -HeadSha <head> -BaseSha <base> -MergeResultSha <merge> -RunId <run>
```

Inspect live PRs and CI workflow runs at the [V2 Pull Requests](https://github.com/g0ldenc0de2027/Development-folder-V.2/pulls) and [GitHub Actions](https://github.com/g0ldenc0de2027/Development-folder-V.2/actions) pages.

## 8. Desktop Shell & Windows Installer (`T-284`)

- **Build External Release Package (outside Git tree):**
  ```powershell
  pwsh -NoProfile -File scripts/build-desktop-installer.ps1 -OutDir <external-release-dir> -BuildExe
  ```
  Produces a deterministic archive, `SHA256SUMS.txt`, and an optional Windows `.exe` setup bundle strictly under the external `$OutDir` so zero binaries are committed to Git.
- **Security & Data Persistence:** binds strictly to `127.0.0.1` with a per-launch random Bearer token, enforces a 3-runtime boundary (the renderer has no direct Node/OS access; LAN opt-in permanently blocks lifecycle/shutdown routes and applies per-source rate lockout), and persists `runtime.sqlite` in a local NTFS non-cloud-sync directory preserved across upgrades and uninstall (`uninstall.ps1`).
