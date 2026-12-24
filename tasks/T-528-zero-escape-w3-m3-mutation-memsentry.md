# T-528 — Zero-Escape v4.0 Wave 3 + Memory/KB M3 Complete

Статус: done

## Зона файлов

- `tasks/T-528-zero-escape-w3-m3-mutation-memsentry.md`
- `tasks/INDEX.md`
- `config/mem-tool-allowlist.json`
- `control-center/test/contract-schema-parity.test.mjs`
- `orchestrator/src/runtime/mem-sentry.mjs`
- `orchestrator/test/kb-lineage.test.mjs`
- `orchestrator/test/mem-sentry.test.mjs`
- `scripts/lib/json-schema-lite.mjs`
- `scripts/lib/kb-lineage.mjs`
- `scripts/plan.mjs`
- `scripts/quality-gate.ps1`
- `scripts/verify-diff-mutation.mjs`
- `scripts/verify-escape-coverage.mjs`
- `security/attack-corpus/v4-vectors.json`
- `security/escapes.jsonl`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `scripts/verify-diff-mutation.mjs`: pure Node 24 diff-scoped micro-mutation (`<=8` мутаторов, внешняя temp-копия, бюджет `<=15s`, `--self-test` доказывает `weakSurvived > 0`, `strongKilled == total`, `docsOnly=NOT_APPLICABLE`).
- `scripts/plan.mjs`: единый планировщик контуров (`tier1|tier2|tier3`, `control-center-ci`, `orchestrator`, `desktop`, `diff-mutation`, полный прогон на `merge_group`).
- `security/attack-corpus/v4-vectors.json` + `security/escapes.jsonl` + `scripts/verify-escape-coverage.mjs`: декларативный корпус вне allowlist `tests/` с `negativeTwin`, SEAL SHA-256 и 100% покрытием `escapedDefects` из `audit-registry.json`.
- `scripts/lib/json-schema-lite.mjs` + AJV-паритет тест в `control-center/test/contract-schema-parity.test.mjs` на `post-task.v1.schema.json`.
- `orchestrator/src/runtime/mem-sentry.mjs` + `config/mem-tool-allowlist.json` + `mem-sentry.test.mjs`: `ACCEPT | REVIEW | QUARANTINE` (writer allowlist, NFKC, BIDI/Unicode Tags, кириллические гомоглифы, секреты, HMAC provenance, режимы `audit`/`enforce`).
- `scripts/lib/kb-lineage.mjs` + `kb-lineage.test.mjs`: `node:sqlite` (`secure_delete=ON`, `FTS5 optimize`, `VACUUM`, `wal_checkpoint(TRUNCATE)`, честный `gitHistoryImmutableNotice: true`).
- `scripts/quality-gate.ps1` и `tests/quality-gate-regressions.ps1`: подключены проверки W3/M3, обновлён `$expectedGateScriptSha256`.
