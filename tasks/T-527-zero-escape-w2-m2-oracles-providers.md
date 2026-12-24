# T-527 — Zero-Escape v4.0 Wave 2 + Memory/KB M2 Complete

Статус: done

## Зона файлов

- `tasks/T-527-zero-escape-w2-m2-oracles-providers.md`
- `tasks/INDEX.md`
- `config/gate-policy.json`
- `config/test-oracle-baseline.json`
- `contracts/post-task.v1.schema.json`
- `control-center/test/shared-kb-vault.test.mjs`
- `orchestrator/src/context/context-providers.mjs`
- `orchestrator/test/context-providers.test.mjs`
- `scripts/lib/dom-contract.mjs`
- `scripts/quality-gate.ps1`
- `scripts/validate-post-task.mjs`
- `scripts/verify-guard-reachability.mjs`
- `scripts/verify-memory-kb-hygiene.mjs`
- `scripts/verify-test-oracles.mjs`
- `scripts/ze-quick.mjs`
- `scripts/ze-quick.ps1`
- `tests/pbt/zero-escape-pbt.test.mjs`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `scripts/verify-test-oracles.mjs` + `config/test-oracle-baseline.json`: сканирует все 4 корня тестов (`tests/`, `control-center/test/`, `orchestrator/test/`, `desktop/test/`), `ORACLE001–012` (`--self-test` 12/12 RED), `--mode shadow|block`, read-only `ratchetSuggestions`.
- `scripts/ze-quick.mjs` + `scripts/ze-quick.ps1`: `<2s` author-time проверка (CRLF/EOF LF/conflict markers/JSON/CLI worker residue `.mimocode/`, `.mimosa/`, `.qoder/`, `.zcode-tmp/`).
- `config/gate-policy.json`: `securityGuards` расширен до 7 модулей / 17 экспортов (`kb-contradiction-guard.mjs`, `claim-grounding.mjs`, `redaction.mjs`, `shared-kb-inbox.mjs`).
- `scripts/lib/dom-contract.mjs`: структурный HTML/ARIA/XSS верификатор, проверен на реальной вёрстке `renderSharedKbInboxCard()` в `shared-kb-vault.test.mjs`.
- `tests/pbt/zero-escape-pbt.test.mjs`: добавлены `PBT-6` (`claim-grounding`) и `PBT-7` (`buildPromptCacheKey` determinism & contentDigest invalidation) — 7/7 PASS.
- `orchestrator/src/context/context-providers.mjs` + `context-providers.test.mjs`: `createLessonsProvider`, `createCanonProvider`, `createObsidianProvider` с детерминированным порядком префикса и `buildProviderBundleDigest`.
- `scripts/verify-guard-reachability.mjs`: исправлен пропуск regex-литералов в `stripCommentsAndStrings` (устранён ложный `GR-DEAD-IMPORT` на `cross-ide-handoff.mjs`).
- `scripts/verify-memory-kb-hygiene.mjs`: подключён `claim-grounding.mjs` (`claimsIndexed`).
- `contracts/post-task.v1.schema.json` + `scripts/validate-post-task.mjs`: строгая JSON Schema 2020-12 и валидатор, запрещающий прямую запись воркеров в канон (`direct_kb_writes: false`).
- `scripts/quality-gate.ps1` и `tests/quality-gate-regressions.ps1`: подключены проверки W2/M2, обновлён `$expectedGateScriptSha256`.
