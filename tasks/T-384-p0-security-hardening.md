# T-384 — P0 security hardening (TemplateFeedback ID traversal, Control Center XSS, Desktop auth lockout)

Статус: in_progress

## Зона файлов

- `tasks/T-384-p0-security-hardening.md`
- `scripts/lib/TemplateFeedback.psm1`
- `tests/df-template-feedback-regressions.ps1`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/control-center.test.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`

## Приёмка

- `P0-01` (`scripts/lib/TemplateFeedback.psm1`): строгий `Assert-TfProposalId` и `Resolve-TfContainedPath` на всех путях записи/import/publish/approve/deny + регрессия в `tests/df-template-feedback-regressions.ps1`.
- `P0-02` (`control-center/src/ui/views/operations-views.mjs`): экранирование `cliTxt` (`esc(cliTxt)`) при рендере Cursor CLI + XSS-регрессия в `control-center/test/control-center.test.mjs` + успешный `npm run build`.
- `P0-04` (`desktop/src/main.mjs`): lockout не-loopback источников проверяется до сверки Bearer-токена, минимальная длина `launchToken >= 32`, ограниченный размер `Map` `failures`, сохранена совместимость с anti-loopback-DoS контрактом в `tests/desktop-installer-checks.ps1` + регрессии в `desktop/test/desktop.test.mjs`.
- Все затронутые наборы тестов и `scripts/quality-gate.ps1` проходят (exit 0).
