# T-515 — security g01 antifakegreen prepush

Статус: done

## Зона файлов

- `.githooks/pre-push`
- `control-center/src/core/df-runner.mjs`
- `scripts/quality-gate.ps1`
- `scripts/verify-anti-fake-green.ps1`
- `scripts/verify-layer-boundaries.mjs`
- `tasks/T-515-security-g01-antifakegreen-prepush.md`
- `tests/df-anti-fake-green-checks.ps1`
- `tests/df-layer-boundary-checks.ps1`
- `tests/git-identity-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- Закрыты `M-P0-01` (`QDR-001`) и `M-P0-02` (`QDR-002`) в `scripts/verify-layer-boundaries.mjs`: regex после `*`/`/`, запрет `.constructor`/`['constructor']`, декодирование `\uXXXX`, проверка всех Node built-ins через `node:module`, токеновый запрет `eval`/`createRequire`/`Reflect[`/`Date[`/`Math[`, fail-closed при отсутствии объявленного чистого модуля, добавлены `claim-grounding.mjs` и `kb-contradiction-guard.mjs` (`scanned=10`, `cases=35`).
- Закрыты `M-P1-06` и `ANT-004`: `verify-anti-fake-green.ps1` сканирует `277` реальных файлов в `Mode=Block` (`0` нарушений), устранены ложные обходы allowlist/Add-Type/EncodedCommand, подключены `verify-layer-boundaries.mjs`, `verify-audit-registry.ps1` (с проверкой `$LASTEXITCODE`) и `verify-anti-fake-green.ps1` в `scripts/quality-gate.ps1`.
- Удалён `eslint-disable-next-line no-control-regex` из `control-center/src/core/df-runner.mjs`.
- `.githooks/pre-push` переведён на доверенные `$gate_root/scripts/verify-task-scope.ps1` и `$gate_root/scripts/verify-push-size.ps1`.
- Независимое ревью DeepSeek Harness пройдено; замечания 1–8 и 10 устранены.
