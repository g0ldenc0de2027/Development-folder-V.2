# T-230 — Studio OS V3.15: Intake/Contract gates, GitHub/C4 scaffold, and Gherkin test scaffolder

Статус: done

## Зона файлов

- `tasks/T-230-v3-15-intake-contract-scaffold-and-gherkin-tests.md`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `tests/df-spec-checks.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/project-viewer-regressions.ps1`

## TaskPacket

- **req_id:** FR-230
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 80
- **max_retries:** 2
- **budget_usd:** 5.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- `SpecEngine.psm1` реализует `Invoke-DfIntakeAudit`, `Invoke-DfContractAudit` и `New-DfGherkinTestScaffold` с fail-closed проверкой путей и Oracle-совместимой генерацией тестов без `skip` и тавтологий.
- `ProjectFactory.psm1` генерирует `intake/questions.md`, `spec/glossary.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/ISSUE_TEMPLATE/{feature,bug,change-request}.md`, `CONTRIBUTING.md`, `SECURITY.md` и (`Full`) `docs/arch/c4.md` в UTF-8 без BOM с LF-переводами строк.
- `scripts/df.ps1` (`16` команд, вкл. `df spec lint|converge|scaffold-tests` и `df gate -Intake|-Contract`) и `scripts/lib/DfMcp.psm1` (`30` инструментов, вкл. `intake_audit`, `contract_audit`, `spec_scaffold_tests_preview`) синхронизированы на `1.0.0-v3.15`.
- Двуязычные руководства Rule 16, `CHANGELOG.md`, `README.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md` и 7 наборов регрессионных тестов обновлены и проходят `df doctor -Release -Json` (`12/12 PASS`).
