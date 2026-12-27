# T-575 — Legacy Mining Hardening (Win32 Job Object, PATH Guard, Honest Stops, write_set Locks, FinOps Estimator & Index-Flag Audit)

- **Статус**: `done`
- **Ветка**: `task/T-575-legacy-mining-v1-hardening`
- **Цель**: Перенести проверенные механизмы из разбора `!_Development_Original_ЭТАЛОН`, `5. AIPANEL` и `Оркестратор` напрямую в живой рантайм Development Folder V.2.

## Зона файлов

- `tasks/T-575-legacy-mining-v1-hardening.md`
- `tasks/INDEX.md`
- `orchestrator/src/runtime/job-object.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `control-center/capabilities.json`
- `control-center/package.json`
- `control-center/src/core/process-supervisor.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/core/worktree-guard.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `scripts/task-worktree-audit.ps1`
- `orchestrator/test/t575-win32-job-and-path.test.mjs`
- `control-center/test/t575-legacy-mining-upgrades.test.mjs`
- `tests/task-worktree-regressions.ps1`

## Критерии приёмки

- [x] `normalizeWindowsPath` (dedupe, skip missing local, preserve UNC without network probe, fail-closed `> 8191`) + `buildHygieneEnv` (`DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=0`, `DOTNET_NOLOGO=true`, `GOTOOLCHAIN=local`, case-insensitive Windows env key dedupe).
- [x] `runWithWin32JobObject` wired into `runSandboxedCommand` (unnamed Job Object, `KILL_ON_JOB_CLOSE`, zero breakaway, `PROC_THREAD_ATTRIBUTE_JOB_LIST` + `HANDLE_LIST`, shared `retainedBytes` cap, trusted `pwsh.exe` + `lpApplicationName`, verified `QueryInformationJobObject`, `forcedDescendantsTerminated`, `PIPE_DRAIN_TIMEOUT`, no silent fallback).
- [x] Honest ADR-0013 stop receipts (`result`, `killedTree`, `ownershipProof`) on `ProcessSupervisor.killPidTree` and `stopJob` (`posix_pid_only` / `killedTree: false` on PID-only `taskkill`).
- [x] Glob-aware `checkWriteSetConflicts` (`projectId:taskId`, polynomial-time segment DP intersection, fail-closed on malformed locks) wired into `queue-workbenches.mjs` ticket `run`.
- [x] FinOps `costPerFirstPassSuccessUsd` + `estimateProjectEffort` (`P50/P80/P95`, honest `percentilesAreEmpirical` with real sample quantiles) + live `app_estimate_project_effort` tool registered in `capabilities.json` and `tool-auth-policy.mjs` (`public-read`, `visibility: ['app', 'model']`).
- [x] `task-worktree-audit.ps1` blocks `S` and all lowercase `git ls-files -v` index flags (incl. combined `s` = `skip-worktree` + `assume-unchanged`) with regression test.
- [x] Relevant V.2 gates and tests pass (`build-ui`, `orchestrator` 131/131, `control-center` 530/530, `task-worktree-regressions` 37/37, `verify-tracked-eol`, `quality-gate` PASS).

## Cross-Review (Codex CLI `gpt-6.3-astra`, read-only)

- Устранены все 14 находок P1/P2: дедупликация ключей окружения Windows без учёта регистра, доверенный `pwsh.exe` и `lpApplicationName` в `CreateProcess`, запрет молчаливого отката при `useWin32JobObject: true`, проверка каждого `QueryInformationJobObject`, учёт `forcedDescendantsTerminated` и `PIPE_DRAIN_TIMEOUT`, общий лимит буфера `retainedBytes` и динамический `maxBuffer`, полиномиальный segment-DP для пересечения glob-паттернов и fail-closed на битых локах, честный `ownershipProof` (`posix_pid_only`, `killedTree: false` на PID-only `taskkill`), перехват всех строчных флагов `git ls-files -v` (`s`), честные эмпирические квантили в `estimateProjectEffort` и переименование `costPerFirstPassSuccessUsd`.

## Верификация

- `control-center/scripts/build-ui.mjs` → exit 0 (`dist/app.html`, 1264 KB)
- `orchestrator npm test` → **131/131 PASS** (0 fail)
- `control-center npm test` → **530/530 PASS** (0 fail)
- `tests/task-worktree-regressions.ps1` → **37 passed, 0 failed**
- `scripts/verify-tracked-eol.ps1` → exit 0
- `scripts/quality-gate.ps1 -SkipRegressionSuites` → `QUALITY-GATE=PASS` (`LAYER-BOUNDARY=PASS`, `GUARD-REACHABILITY=PASS`, `NO-SHELFWARE=PASS` 318/318 live, 0 unwired)
