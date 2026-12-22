# T-492 — Harden signing ACL/version, profile vault lock, async process drain/Dockerfile, forecast validation, and CLI token parser (PS-P2-1..5)

Статус: done

## Зона файлов

- `scripts/lib/StudioSigning.psm1`
- `scripts/lib/StudioProfile.psm1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/DepsVulnScanner.ps1`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/lib/ProjectForecast.psm1`
- `scripts/lib/DfCliHelpers.psm1`
- `tests/df-t492-ps-hardening-checks.ps1`
- `tests/df-profile-regressions.ps1`
- `tasks/T-492-ps-infra-hardening.md`

## Приёмка

- PS-P2-1: `StudioSigning.psm1` создаёт приватный ключ сразу с owner-only ACL (без TOCTOU окна, через staging + atomic move при `-Force`); проверяет `schemaVersion -eq 1` и `$payloadVer -in @(1, 2)` (`-eq 2` вместо `-ge 2`), отклоняя будущие версии с `SIGNING_UNSUPPORTED_PAYLOAD_VERSION`.
- PS-P2-2: `StudioProfile.psm1` сериализует доступ к vault через `Acquire-KbIndexLock` (`KbIndex.psm1`) с `finally`-освобождением; заменяет голый `CreateNew` lock в `Set-ProfileRepositoryFiles` на `Acquire-KbIndexLock` (исключает вечное зависание на stale lock).
- PS-P2-3: `TemplateFeedback.psm1` (`Invoke-TfGit`), `DepsAudit.psm1` (`New-DfSbom` git log) и `DepsVulnScanner.ps1` (`Get-TrivyDbMetadata`) асинхронно читают оба потока (`ReadToEndAsync`) до `WaitForExit(timeout)` с `Kill` по таймауту; `DepsAudit.psm1` разворачивает `ARG`-дефолты в `FROM ${...}` и отказывает `DEPS_DOCKER_UNRESOLVED_BASE_IMAGE` при неразрешённом `${...}`, а также считает `USER 00`/`000`/`00:00` root (`DEPS_DOCKER_ROOT_USER`).
- PS-P2-4: `ProjectForecast.psm1` отклоняет отрицательные, `NaN` и `Infinity`/`-Infinity` значения метрик (`PROJECT_FORECAST_INVALID_INPUT`) в `Get-ProjectDoraAiMetrics`, `Get-ProjectGovernanceMetrics` и `Get-ForecastMedianValue`.
- PS-P2-5: `DfCliHelpers.psm1` (`Parse-CliTokens`) отклоняет пропущенное значение флага перед следующим флагом (`DF_MISSING_OPTION_VALUE:<flag>`), сохраняя поддержку отрицательных чисел.
- Все изменённые файлы строго `<= 1500 LOC` (особенно `TemplateFeedback.psm1` и `DepsAudit.psm1`).
- Проверки: `df-profile-regressions.ps1` (вкл. `df-t492-ps-hardening-checks.ps1`), `df-signing-checks.ps1`, `df-deps-regressions.ps1`, `df-template-feedback-regressions.ps1`, `project-forecast-regressions.ps1`, `df-cli-regressions.ps1`, `df-architecture-checks.ps1`, LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
