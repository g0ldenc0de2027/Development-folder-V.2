# T-565 — DF Quality Combine Wave 2: Unified 7-AI Harness, Layer 0 Harvester, Evidence Verifier & Vendor Scoreboard

- **Статус**: `done`
- **Ветка**: `task/T-565-quality-combine-wave2`
- **Цель**: Исключить зависания всех 7 ИИ-аудиторов, галлюцинации и холостые прогоны: добавить единый `CLI Execution Harness` (`idleTimeoutMs`, stream heartbeat, сохранение частичного вывода при `exitCode: 126`, `buildAuditShardInvocation` для всех 7 CLI и `cleanupMimoResidue`), pure-L1a движок `audit-verifier-logic.mjs` (TAMAS-изоляция, микро-шардирование по `Code Graph`, структурная проверка `file:line/symbol` + `snippetHash`, анти-«театр верификации», Tricorder Vendor Precision Scoreboard и Fault-Injection Recall Eval) и L1b `audit-harvester.mjs` (Слой 0 за 0 токенов, `verifyAuditFindingsAgainstDisk`, `runCombineAudit` для `A1`/`A2`/`A3`).

## Зона файлов

- `tasks/T-565-quality-combine-wave2.md`
- `tasks/INDEX.md`
- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/audit-verifier-logic.mjs`
- `control-center/src/core/audit-harvester.mjs`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/src/core/improvement-journal-logic.mjs`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/test/audit-combine-wave2.test.mjs`

## Критерии приёмки

- [x] `improvement-inspector-runner.mjs` поддерживает `idleTimeoutMs` (`exitCode: 126`, сохраняет частичный `stdout`), `onProgress` heartbeat, `buildAuditShardInvocation` для всех 7 CLI и безопасный `cleanupMimoResidue`; `fleet-prompt-runner.mjs` мапит `126` на `CLI_IDLE_TIMEOUT`.
- [x] `audit-verifier-logic.mjs` внесён в `config/pure-l1a-manifest.json` и проходит `verify-layer-boundaries.mjs` (0 нарушений): `sanitizeUntrustedAuditPayload`, `planAuditMicroShards`, `verifyFindingStructure`, `buildAdversarialRefutationPrompt`, `mergeVerificationOutcome`, `computeVendorPrecisionScoreboard`, `runFaultInjectionRecallEval`.
- [x] `audit-harvester.mjs` реализует `collectLayer0Facts` (git SHA/scopeHash с санитизированным `GIT_*`, `engines.node` lockfile drift, `ds:audit` полнота, read-only SQLite счётчики), `verifyAuditFindingsAgainstDisk` (c `resolveScopedPath` и отказом traversal) и `runCombineAudit` (`A1`/`A2`/`A3` с неизменяемым манифестом и частичным восстановлением при таймауте шарда).
- [x] `improvement-journal.mjs` и `tool-auth-policy.mjs` подключают `run_combine_audit` (`authenticated-write`), `verify_audit_findings` и `get_vendor_scoreboard` (`public-read`).
- [x] `improvement-journal-logic.mjs` сохраняет `filePath`/`file_path`, `lineStart`, `lineEnd`, `symbol` при парсинге JSON-находок для честной дисковой верификации и фильтрации шардов.
- [x] `control-center/test/audit-combine-wave2.test.mjs` зарегистрирован в `control-center/package.json` (`scripts.test`) и не содержит буквальных секретных строк.
- [x] Все тесты, `verify-layer-boundaries.mjs`, `verify-no-shelfware.mjs`, `ds:check`, `ds:audit`, `build`, cross-review, pre-push и Hosted CI зелёные.
