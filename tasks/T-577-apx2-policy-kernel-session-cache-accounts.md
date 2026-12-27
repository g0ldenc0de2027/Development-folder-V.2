# T-577 — APX2 Wave 3 Port (Policy Kernel, Local Session Security, Durable Reconciliation, Verified Cache Fabric & Safe Fleet Accounts Export)

- **Статус**: `done`
- **Ветка**: `task/T-577-apx2-policy-kernel-session-cache-accounts`
- **Цель**: Портировать в DF V.2 Control Center fail-closed ядро политик (E0–E4 + одноразовые owner approvals), защиту локальных сессий (origin/Host + one-shot bootstrap), долговечную сверку задач (DISPATCH_INTENT → OUTCOME_UNKNOWN → CAS reconcileJobOutcome), Verified Cache Fabric (SHADOW/kill-switch/скан секретов/парная оценка промоушена) и безопасный анонимизированный экспорт аккаунтов флота (`IMP-0112`..`IMP-0117`).

## Зона файлов

- `tasks/T-577-apx2-policy-kernel-session-cache-accounts.md`
- `tasks/INDEX.md`
- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/local-session-security.mjs`
- `control-center/src/core/multi-account-telemetry.mjs`
- `control-center/src/core/policy-kernel.mjs`
- `control-center/src/core/process-supervisor.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/test/t577-apx2-security-cache-accounts.test.mjs`

## Критерии приёмки

- [x] `control-center/src/core/policy-kernel.mjs` (pure L1a): классы эффектов `E0..E4`, 22 `POLICY_REASON_CODES`, полная валидация схемы политик без молчаливого фолбэка, строгий `SESSION_ABSENT === 'ABSENT'`, одноразовое хранилище одобрений владельца `createMemoryApprovalStore()`, детерминированный `decisionDigest`.
- [x] `control-center/src/core/local-session-security.mjs` (pure L1a, подключён в `control-center/src/server/mcp-server.mjs`): 256-битная base64url-сессия, привязка `trustedServerOrigin` + `Host`, одноразовый bootstrap в `HttpOnly; SameSite=Strict`, проверка единственного заголовка, активное окно времени `[issuedAtMs, expiresAtMs)`.
- [x] `control-center/src/core/tool-auth-policy.mjs` + `control-center/src/modules/registry.mjs`: вызов `evaluateToolPolicyKernel` внутри `invokeTool()` до `entry.handler()` при активных `emergencyState`/`policySubject`/`approvalStore`, проверка `payloadDigest`, защита `Object.hasOwn()`, классификация `safe_export` как `authenticated-read`.
- [x] `control-center/src/core/process-supervisor.mjs`: `DISPATCH_STATES`, защита неразрешённых задач от удаления в `pruneCompletedJobs()`, перевод остановленных неразрешённых задач в `OUTCOME_UNKNOWN`, CAS `reconcileJobOutcome()` только для не запущенных `OUTCOME_UNKNOWN` с per-job блокировкой и `stateRev`.
- [x] `control-center/src/core/cache-engine.mjs`: `CACHE_MODES`, `FORBIDDEN_CACHE_TYPES`, односнимочное сканирование ключей секретов (против `toJSON()` TOCTOU и ключей `api_key`, `accessToken`, `refresh_token`, `authorization`, `cookie`, `_appToken`), изолированный `SHADOW`, read-only `get()`, provider-scoped ключи (совместимые с `T-559`), строгий неокруглённый `evaluatePairedCachePromotion()`.
- [x] `control-center/src/core/multi-account-telemetry.mjs` + `control-center/src/modules/usage-economics.mjs`: `buildSafeAccountsExport()` с локальными псевдонимами (`acct-001`), allowlist провайдеров/тарифов, строгими ISO-таймстемпами и исключением произвольных строк/email/заметок; подключён как `app_fleet_accounts({ action: 'safe_export' })`.
- [x] `config/pure-l1a-manifest.json`: добавлены `policy-kernel.mjs` и `local-session-security.mjs`.
- [x] Регрессионные тесты в `control-center/test/t577-apx2-security-cache-accounts.test.mjs`, подключённые в `control-center/package.json`.

## Cross-Review (Codex CLI `gpt-6.3-astra`, RO)

Устранены все 17 находок (8 P1 + 9 P2) и добавлено усиление `Object.hasOwn()`: полная валидация политик без фолбэка, строгий `SESSION_ABSENT`, одноразовые server-side approvals, проверка `payloadDigest`, защита от `toJSON()` TOCTOU и расширенный скан секретов в `cache-engine.mjs`, совместимость `LocalCasCache.get()` с `T-559`, изоляция `SHADOW`, CAS `reconcileJobOutcome()` с per-job блокировкой, строгий `trustedServerOrigin` + `Host` и активное окно часов в `local-session-security.mjs`, удаление прямых вызовов `Date.now()` из pure L1a-модулей, чистые фикстуры без secret-like токенов.

## Верификация

- `control-center`: `ds:generate`, `ds:check`, `ds:audit` → **`PREMIUM 10.0/10`** (0 блокеров)
- `control-center`: `build` → `dist/app.html` собран
- `control-center`: `t577 + audit-wave4 + auth + arch` → **33/33 PASS**
- `T-547` → **5/5 PASS**
- `verify-layer-boundaries.mjs` → **`LAYER-BOUNDARY=PASS`** (`scanned=22 ioModules=41 findings=0`)
- `scripts/quality-gate.ps1` → **38/38** regression suites PASS, **24/24** ARBITER orchestrator PASS, **19/19** Desktop shell PASS, `DESIGN-ENGINE-SELF-GATE=PASS`, `actionlint` PASS
- `gitleaks dir` → **no leaks found** (`14.82 MB`)
- `pre-commit` → **`WORKTREE-AUDIT=PASS`**
