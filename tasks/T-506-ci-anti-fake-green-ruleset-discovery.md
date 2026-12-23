# T-506: CI --ignore-scripts, Main Ruleset Parity, Anti-Fake-Green Discovery & Gate Hardening

| Поле | Значение |
|---|---|
| Статус | done |
| Исполнитель | ZCode/GLM (plan) + Lead (Antigravity, implementation & verification) |
| База | `main` |

## Цель
Закрыть находки `QDR-23`, `M-P1-18`, `M-P1-04`, `ZCD-06` и `ZCD-09` в CI, манифесте правил `main`, сканере `verify-anti-fake-green.ps1`, регрессионных privacy-сканах и диагностике таймаута `Invoke-RegressionSuitePool`.

## Зона файлов
- `.github/workflows/quality-gate.yml`
- `config/github/main-ruleset.json`
- `scripts/github/verify-settings.ps1`
- `scripts/verify-anti-fake-green.ps1`
- `scripts/quality-gate.ps1`
- `tests/df-anti-fake-green-checks.ps1`
- `tests/github-merge-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-506-ci-anti-fake-green-ruleset-discovery.md`

## Изменения
- **QDR-23**: `npm ci` → `npm ci --ignore-scripts` в `.github/workflows/quality-gate.yml`.
- **M-P1-18**: в `config/github/main-ruleset.json` добавлен `additionalContexts: ["control-center-ci"]`, `verifiedAt: "2026-12-22"`; `scripts/github/verify-settings.ps1` проверяет полное множество контекстов (ordinal, без дублей/пропусков/лишних).
- **M-P1-04**: в `scripts/verify-anti-fake-green.ps1` добавлены `-ScanRepoDefaults`, `-TargetListFile`, дедупликация целей, вывод `targets` и fail-closed на пустом/недоступном наборе целей в **обоих** режимах (`Shadow` и `Block`); расширен `tests/df-anti-fake-green-checks.ps1`.
- **ZCD-06**: ограничены квантификаторы в privacy-регулярках (`{1,64}`, `{1,10}`, `{0,8}`) и добавлен `[TimeSpan]` таймаут (`2s`) с fail-closed находкой `privacy-regex-timeout` в `tests/quality-gate-regressions.ps1`.
- **ZCD-09**: в `scripts/quality-gate.ps1` добавлена печать `TIMEOUT DIAGNOSTICS` (`stdoutBytes`, `stderrBytes`, `drainCompleted`) при таймауте сьюта; обновлён `$expectedGateScriptSha256` и добавлены проверки в `tests/quality-gate-regressions.ps1`.

## Проверка
- `pwsh -NoProfile -File tests/df-anti-fake-green-checks.ps1`
- `pwsh -NoProfile -File tests/quality-gate-regressions.ps1`
- `pwsh -NoProfile -File tests/df-layer-boundary-checks.ps1`
- `pwsh -NoProfile -File scripts/verify-tracked-eol.ps1`
