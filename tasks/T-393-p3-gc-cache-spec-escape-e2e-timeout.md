# T-393 — Cache df task gc patch-ids, harden SpecEngine Gherkin scaffold escaping/collisions, and raise E2E native tool timeout

Статус: in_progress

## Зона файлов

- `tasks/T-393-p3-gc-cache-spec-escape-e2e-timeout.md`
- `scripts/df.ps1`
- `scripts/lib/SpecEngine.psm1`
- `tests/df-e2e-blackbox-regressions.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- `scripts/df.ps1` (`P3-04`): кэш `$commitPatchIdCache` и `$basePatchSetByMb` в `df task gc` исключает повторный `git log -p | git patch-id` для общих базовых коммитов.
- `scripts/lib/SpecEngine.psm1` (`P3-05`): `New-DfGherkinTestScaffold` экранирует `\`, `"`, `%` (`%%` для Go `t.Fatalf`) и устраняет перезапись при коллизии stem (`api-v1.feature` / `api_v1.feature`).
- `tests/df-e2e-blackbox-regressions.ps1`: `Invoke-NativeTool` расширен по умолчанию до `[int]$TimeoutMs = 240000` для стабильной холодной компиляции Go на CI.
- Пройдены benchmark `df task gc -IncludeMergedWorktrees -DryRun`, `df-cli-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `df-e2e-blackbox-regressions.ps1` и `verify-tracked-eol.ps1`.
