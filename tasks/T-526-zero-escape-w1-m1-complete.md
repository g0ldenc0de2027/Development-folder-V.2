# T-526 — Zero-Escape v4.0 Wave 1 + Memory/KB M1 Complete

Статус: done

## Зона файлов

- `tasks/T-526-zero-escape-w1-m1-complete.md`
- `tasks/INDEX.md`
- `.githooks/pre-push`
- `.github/CODEOWNERS`
- `.github/workflows/quality-gate.yml`
- `AGENTS.md`
- `config/audit-registry.json`
- `config/gate-policy.json`
- `config/pure-l1a-manifest.json`
- `control-center/src/core/shared-kb-inbox.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `scripts/lib/DfCliTask.ps1`
- `scripts/quality-gate.ps1`
- `scripts/verify-anti-fake-green.ps1`
- `scripts/verify-layer-boundaries.mjs`
- `tests/df-layer-boundary-checks.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `.githooks/pre-push` (`ZE4-SEC-01`, P0): fail-closed `HOOK-TRUST-ROOT-UNVERIFIED` при отсутствии `verify-git-hook-context.ps1` относительно `$0`; сняты опасные env-переменные (`NODE_OPTIONS`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT`, `ARBITER_POLICY_SECRET`, `PERL5OPT`, `PYTHONINSPECT`); убран `exec pwsh` (финальная проверка `HEAD`/hooks всегда выполняется); сверка `published_main` с `refs/remotes/origin/main`; добавлен fail-open `<5ms` shell-append в `auto-calibrate/pending.jsonl` при отказах.
- `scripts/verify-anti-fake-green.ps1` и `config/gate-policy.json` (`ZE4-AFG-01`): добавлены `G05-SILENTLY-CONTINUE` и `G05-SET-PLUS-E`, усилен `-SelfTest` (проверка `tests/../scripts/bad.ps1`), добавлен честный счётчик `excludedFilesCount`.
- `scripts/verify-layer-boundaries.mjs` + `config/pure-l1a-manifest.json` + `.github/CODEOWNERS` (`ZE4-G01-01`): список pure L1a модулей вынесен в защищённый CODEOWNERS-манифест; `runPermissionCanary()` импортирует реальные pure L1a модули (`kernel-primitives.mjs`, `claim-grounding.mjs`, `kb-contradiction-guard.mjs`) под `node --permission`.
- Бюджет CI (`ZE4-CI-01`): `QUALITY-GATE-TIMING` в `scripts/quality-gate.ps1`, `-SkipLiveDuplicates` для `df-layer-boundary-checks.ps1` (убран повторный живой прогон G-01/reachability/attack-corpus), условная генерация токенов в `quality-gate.yml` (`generate.mjs --check`), обновлён SHA-256 пин в `tests/quality-gate-regressions.ps1`.
- `config/audit-registry.json` и `df task index -Check`: заполнены `failureLayer` и `chain` у всех 30 `defects[]`, `config/pure-l1a-manifest.json` добавлен в `tier3RequiredPaths`; `df task index -Check` падает с `DF_TASK_INDEX_DRIFT` при рассинхронизации `tasks/INDEX.md`.
- M1 polish: добавлена каноническая таблица «Словарь памяти и БЗ» в `AGENTS.md`; добавлена проверка `callerToken`/`expectedToken`/`requireAuth` (`INBOX_TRIAGE_UNAUTHORIZED`) в `triageSharedKbInboxItem()` с пробросом из `knowledge-base.mjs` и тестом `T-526` в `shared-kb-vault.test.mjs`.
