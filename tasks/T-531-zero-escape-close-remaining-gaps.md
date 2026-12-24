# T-531 — zero escape close remaining gaps

Статус: done

## Зона файлов

- `.githooks/pre-push`
- `config/architecture-budget.json`
- `control-center/test/operator-desk-wave2.test.mjs`
- `scripts/quality-gate.ps1`
- `tasks/INDEX.md`
- `tasks/T-531-zero-escape-close-remaining-gaps.md`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `scripts/ze-ratchet.mjs --write` снизил `monolithRatchetMaxLines["scripts/project-viewer.html"]` с `3030` до `2985`; повторный `--check` возвращает `suggestionCount: 0`.
- `control-center/test/operator-desk-wave2.test.mjs` проверяет все 6 экранов через `scripts/lib/dom-contract.mjs` (`assertNoRawScriptOrHandler`, `assertAriaValid`).
- `scripts/quality-gate.ps1` запускает живые `plan.mjs --base $BaseRef`, `verify-diff-mutation.mjs --base $BaseRef --mode shadow` и `verify-diff-checkwash.mjs --base $BaseRef --mode shadow` после разрешения `$env:PR_BASE_BRANCH` (работает и в локальном `pre-push`, и на GitHub Actions PR).
- `.githooks/pre-push` запускает `npm test` в `control-center`, если `plan.mjs --base "$published_main"` видит `control-center-ci` (и установлен `node_modules`).
- `$expectedGateScriptSha256` обновлён в `tests/quality-gate-regressions.ps1`; `tasks/INDEX.md` синхронизирован через `df task index -Write && -Check`.
