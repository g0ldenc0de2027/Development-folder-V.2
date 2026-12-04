# T-234 — Test-Oracle weak assertion and Red-First, Anti-Thrash, DepsAudit SARIF L2, S2-AUTO breaker, and Context Budget Manifest

Статус: done

## Зона файлов

- `tasks/T-234-oracle-anti-thrash-sarif-and-s2-breaker.md`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/df.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-spec-checks.ps1`

## TaskPacket

- **req_id:** FR-234
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 60
- **max_retries:** 2
- **max_rework:** 2
- **wall_clock_min:** 45
- **budget_usd:** 5.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- В `scripts/lib/StudioWorkflow.psm1` усилен `Invoke-DfTestOracleAudit` (AST-проверка PowerShell и детектор слабых assertions `ORACLE_WEAK_ASSERTION`), а также добавлены `Test-DfAntiThrash` (`error_fingerprint` и осцилляция `A->B->A`) и `Test-DfRedFirstEvidence` (цепочка `base_red -> fix_green -> merge_result_green`).
- В `scripts/lib/DepsAudit.psm1` добавлен и экспортирован `ConvertTo-DfSarifReport` (SARIF 2.1.0 L2 без путей хоста), проброшенный в `df deps audit -SarifOutPath`.
- В `scripts/lib/SpecEngine.psm1` реализованы `Test-DfS2AutoBreaker` по ADR-02 (автопроход без паузы только для чистого `Lite/C1`, стоп на Карточке допущений для `Standard/Full` и при risk-триггерах), интеграция `s2AutoBreaker` в `Invoke-DfIntakeAudit` и `New-DfContextBudgetManifest` (`orch.ctxpack.v1` с `dropped[]` и запретом отбрасывать `rules/task`, команда `df spec context-pack`).
- Регрессионные наборы `tests/df-workflow-checks.ps1`, `tests/df-deps-regressions.ps1`, `tests/df-spec-checks.ps1`, `tests/df-cli-regressions.ps1`, `tests/df-mcp-regressions.ps1` и аудит области/worktree проходят без ошибок.
