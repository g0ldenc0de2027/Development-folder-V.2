# T-529 — zero escape w4 m4 governance xray

Статус: done

## Зона файлов

- `contracts/review-attestation.v1.schema.json`
- `control-center/src/core/context-xray.mjs`
- `control-center/test/contract-schema-parity.test.mjs`
- `control-center/test/crossmem-intelligence.test.mjs`
- `scripts/build-task-packet.mjs`
- `scripts/quality-gate.ps1`
- `scripts/verify-memory-kb-hygiene.mjs`
- `scripts/verify-review-attestation.mjs`
- `scripts/verify-test-oracles.mjs`
- `scripts/ze-ratchet.mjs`
- `tasks/INDEX.md`
- `tasks/T-529-zero-escape-w4-m4-governance-xray.md`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `scripts/build-task-packet.mjs --self-test` PASS: формирует детерминированный task-packet с `riskTier`, `forbiddenPaths` (включая ReadOnly `0. OBSIDIAN` и исключённый `3. КОНТЕНТ ЗАВОД`), `<=3` сырых гардов `memory-pack`, обязательными проверками и контрактом `post-task.v1` (`directKbWritesAllowed: false`).
- `contracts/review-attestation.v1.schema.json` + `scripts/verify-review-attestation.mjs --self-test` PASS: проверяет `head_sha`, `base_sha`, `diff_sha256`, `author_model_family !== reviewer_model_family`, `>=5` конкретных находок для Tier-3 `approve`, блокировку `approve` с P0/P1 и fallback `owner_waiver` с проверкой `expires_at`.
- `scripts/ze-ratchet.mjs --self-test` PASS: `--check` строго read-only и не мутирует конфиги; `--write` только снижает `g04BoolParamBaseline`, `monolithRatchetMaxLines` и `test-oracle-baseline.json` (`counts`).
- `control-center/src/core/context-xray.mjs` (`FLEET_XRAY_ADAPTERS`, `collectFleetContextXray`): все 8 инструментов флота (`codex`, `antigravity`, `kimi`, `deepseek`, `qoder`, `mimo`, `zcode`, `workbuddy`) с честной доступностью (`ok | needs-export | api-only`) и `null` вместо фейковых нулей; подтверждено тестом `T-529 M4` в `control-center/test/crossmem-intelligence.test.mjs`.
- `scripts/verify-memory-kb-hygiene.mjs --self-test` PASS: би-темпоральный срез `--as-of <ISO>` и детерминированный `--suggest-links` (`A-MEM`) строго по существующим ID без выдуманных `wikilinks`.
- `control-center/test/contract-schema-parity.test.mjs`: AJV strict parity для `contracts/review-attestation.v1.schema.json` и `json-schema-lite.mjs` PASS.
- `scripts/quality-gate.ps1` запускает все 4 новых `--self-test`; `$expectedGateScriptSha256` обновлён в `tests/quality-gate-regressions.ps1`; `tasks/INDEX.md` синхронизирован через `df task index -Write && -Check`.
