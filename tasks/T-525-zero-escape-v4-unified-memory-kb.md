# T-525 — Zero-Escape v4.0 + Unified Memory & KB Integration

Статус: done

## Зона файлов

- `tasks/T-525-zero-escape-v4-unified-memory-kb.md`
- `tasks/INDEX.md`
- `config/audit-registry.json`
- `control-center/src/core/shared-kb-inbox.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `orchestrator/src/context/context-compiler.mjs`
- `orchestrator/src/runtime/malfex-guard.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `scripts/quality-gate.ps1`
- `scripts/verify-anti-fake-green.ps1`
- `scripts/verify-guard-reachability.mjs`
- `scripts/verify-layer-boundaries.mjs`
- `scripts/verify-memory-kb-hygiene.mjs`
- `tests/gate-attacks/run-gate-attacks.mjs`
- `scripts/lib/micro-pbt.mjs`
- `tests/pbt/zero-escape-pbt.test.mjs`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- G-01 closed-world (`scripts/verify-layer-boundaries.mjs`): рекурсивный обход `core/**` (закрыта слепая зона `core/adapters/`), правила `G01-PURE-TAINTED-BY-IO`, `G01-PROTO-ESCAPE` (`Object.getPrototypeOf` / `getOwnPropertyDescriptor`) и `G01-CHARCODE-ESCAPE` (`String.fromCharCode`) + self-test (45 кейсов, canary-permission PASS, live `scanned=10 ioModules=28 findings=0`).
- `orchestrator/src/runtime/malfex-guard.mjs` и `process-runner.mjs`: immutable Proxy `DANGEROUS_TOOLS`, `normalizeToolName` (strip invisible/BIDI/Unicode Tags + NFKC + lowercase), закрытие P2-обхода без `sandboxVerified === true` или HMAC-политики, строгая `canonicalizeForSign` (блокировка `__proto__`/`constructor`/`prototype`, non-plain objects, `BigInt`, functions, circular refs → `ArbiterError` 403), опциональные TTL (`expiresAt`) и одноразовый `nonce` LRU replay-guard, запрет SYSTEM pipe SID (`S-1-5-1/18/19/20/32-544`) и `..`/длинных суффиксов, фолдинг кириллических гомоглифов в `wrapUntrustedMarkdownAsData`.
- `orchestrator/src/context/context-compiler.mjs`: кириллица-aware `estimateTokens`, default-untrusted обёртка для `retrieval`/`history`/`evidence`, карантин `injectionFlagged` (`injection_quarantined`), расчёт бюджета после обёртки, санитизация `{{LESSON:*}}` (`[QUARANTINED_LESSON]`), опциональный `contentDigest` в `buildPromptCacheKey` (обратно совместимо), чистая функция `buildUnifiedMemoryPack` (`<=3` guards, `<=2` refs, `<=450t`).
- `control-center/src/core/shared-kb-inbox.mjs` и `control-center/test/shared-kb-vault.test.mjs`: `findLegacyArchivedDecision` требует точного совпадения имени файла (`stem === cleanId`); `runSharedKbRebind` проверяет SHA-256 `rebind-vault.ps1` против `expectedSha256` или `rebindScriptSha256` в `.kb-vault.json` (покрыто регрессионным тестом `T-525`).
- `scripts/verify-guard-reachability.mjs`: лексический stripper комментариев/строк, детектор `GR-DEAD-IMPORT`, реальная проверка `ns.export` для `import * as ns`.
- `scripts/verify-anti-fake-green.ps1`: нормализация сегментов пути в `Test-AllowlistedPath` (закрыт обход `tests/../`), регистронезависимые `(?i)` правила G-05 (`G05-OR-TRUE`, `G05-CONTINUE-ON-ERROR`, `G05-IF-FALSE`), детектор косвенных `& ('Invoke-'+'Expression')`, `[scriptblock]::Create` и `Start-Process -ArgumentList '-enc'`.
- `scripts/lib/micro-pbt.mjs` и `tests/pbt/zero-escape-pbt.test.mjs`: zero-deps seeded `mulberry32` + greedy shrinking, 5 PBT-сценариев; расширенный корпус `tests/gate-attacks/run-gate-attacks.mjs` (36 векторов).
- `scripts/verify-memory-kb-hygiene.mjs`: zero-deps Node 24 CLI (`--hygiene`, `--search` с Authority-Aware RRF `<=3/<=500t`, `--pack`, `--scorecard` с честным `defined: false`/`null` при отсутствии знаменателя); подключён в `scripts/quality-gate.ps1` вместе с `zero-escape-pbt.test.mjs`.
- `config/audit-registry.json`: добавлены 5 реальных записей `escapedDefects` (`ESC-A3-G01-PROTO`, `ESC-A3-MALFEX-P2-REPLAY`, `ESC-A3-CTX-UNTRUSTED`, `ESC-A3-AFG-TRAVERSAL`, `ESC-A3-GR-DEAD-IMPORT`).
- Внешние контуры (вне репозитория DF V.2): обновлён `Auto-Calibrate v1.1` (Union-Find Pareto clustering → `frontier=11, dominated=0`, `ac pack`/`flush`/`evolve --emit-proposals`, fail-open hooks, 7/7 tests PASS), добавлено предложение `notes/40-proposals/zero-escape-v4-and-unified-memory-architecture.md` в `0. OBSIDIAN` (PII scan `0` findings, `reindex`/`status` `ok: true`, `allLocked: true`), создан `DEPRECATED_README.md` в архивной папке `3. ВТОРАЯ ПАМЯТЬ для AI` с редактированной сводкой `gitleaks` (`280` совпадений, без удаления файлов).
