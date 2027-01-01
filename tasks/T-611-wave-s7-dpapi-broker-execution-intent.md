# T-611: Wave S7 — Windows DPAPI/Named-Pipe Broker & Transactional Execution-Intent

- **Статус**: done
- **Ветка**: `task/T-611-wave-s7-dpapi-broker-execution-intent`
- **Журнал**: закрывает `IMP-0115` (P1) и `IMP-0242` (P1).

## Цель
1. **`IMP-0115`**: реализовать в `orchestrator/src/adapters/credential-broker.mjs` и подключить в `df orch adapters`:
   - `createNamedPipeBrokerGuard`: owner-only SID (отклоняет системные/сервисные SID), `denyLowIntegrity`, совпадение kernel PID, ограничение кадра `64 KiB` (`MAX_PIPE_FRAME_BYTES = 65536`), окно анти-реплея `256` (`MAX_PIPE_REPLAY_WINDOW = 256`) + строгая монотонность `seq`.
   - `sealSecretEnvelope` / `unsealSecretEnvelope`: Windows DPAPI (`ProtectedData`, секрет только через `stdin`) и AES-256-GCM fallback-конверт с непрозрачным `toJSON() -> '<dpapi-sealed>'`.
   - `reconcileGitCasRef`: строгая валидация ref/OID, CAS-план `git update-ref` и read-only crash reconciliation.
   - `generateDrEd25519KeyPair`, `signDrSnapshotEd25519`, `verifyDrSnapshotEd25519`: каноническая подпись и проверка DR-снимков на Ed25519.
2. **`IMP-0242`**: реализовать транзакционный admission намерений исполнения и защищённый append-only журнал доказательств:
   - Pure L1a `control-center/src/core/execution-intent.mjs` (зарегистрирован в `config/pure-l1a-manifest.json`): deny-unknown-fields `StartExecution`, запрет `workspacePath`/`workspace_path`, digest-pinned `imageDigest`/`candidateDigest`, защита `findingId` и `sessionName` от `../`, exact-replay vs `REQUEST_CONFLICT`, `resampleExecutionAdmission` (полуоткрытое окно `[start,end)` и вычитание `blackouts`), CAS-переходы `pending -> reconciling -> admitted | needs_attention`.
   - IO `control-center/src/core/execution-intent-store.mjs`: `BEGIN IMMEDIATE`, SQLite `ordinal INTEGER PRIMARY KEY AUTOINCREMENT` (без лимита 4096), immutability triggers (`BEFORE UPDATE`/`DELETE`), проверка `lstat`/symlink/hardlink/`O_NOFOLLOW`, `fsync` JSONL + manifest с детекцией усечённых/лишних/изменённых строк.
   - Подключено live в `control-center/src/modules/spec-gate-security.mjs` (`evaluateExecutionIntentReadiness`).

## Зона файлов
- `orchestrator/src/adapters/credential-broker.mjs`
- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/test/t611-dpapi-pipe-broker.test.mjs`
- `control-center/src/core/execution-intent.mjs`
- `control-center/src/core/execution-intent-store.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/test/t611-execution-intent-and-broker.test.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/package.json`
- `config/pure-l1a-manifest.json`
- `tasks/T-611-wave-s7-dpapi-broker-execution-intent.md`
- `tasks/INDEX.md`

## Верификация
- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix orchestrator test`
- `npm --prefix desktop test`
- `node scripts/verify-no-shelfware.mjs`, `node scripts/verify-layer-boundaries.mjs`, `node scripts/df-defect-immunity.mjs`, `node scripts/verify-test-oracles.mjs`
- `pwsh -NoProfile -File scripts/verify-architecture-budget.ps1`, `pwsh -NoProfile -File scripts/verify-anti-fake-green.ps1`, `pwsh -NoProfile -File scripts/verify-task-scope.ps1`
- Cross-family RO review: Codex CLI (`gpt-6.3-astra`, `low`)
