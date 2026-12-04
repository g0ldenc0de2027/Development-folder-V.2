# T-232 — Orch v1 contracts, TaskPacket v3 deny_set, independence_score, ManualRelay, and AGENTS-HEADLESS

Статус: done

## Зона файлов

- `tasks/T-232-orch-contracts-and-taskpacket-v3.md`
- `contracts/orch.task.v1.schema.json`
- `contracts/orch.result.v1.schema.json`
- `contracts/orch.evidence.v1.schema.json`
- `contracts/orch.review.v1.schema.json`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/df-mcp-regressions.ps1`

## TaskPacket

- **req_id:** FR-232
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

- Созданы 4 строгие JSON Schema в `contracts/orch.{task,result,evidence,review}.v1.schema.json` с `additionalProperties: false` и проверкой `self_review: false` в `orch.review.v1`.
- В `scripts/lib/StudioWorkflow.psm1` усилен `Get-DfTaskPacket` (`deny_set` против атак trust-handoff и untrusted `.md` инструкций, числовой конверт `A3`, экспорт `Get-DfReviewIndependenceScore` по 5 осям и `Get-DfManualRelayTemplates` через `-IncludeManualRelay`), а `Get-DfAgenticSbom` дополнен `headlessProfile` и `orchContracts`.
- В `scripts/lib/DfMcp.psm1` (`Invoke-DfAgentsSync`) и `scripts/df.ps1` добавлены профиль `AGENTS-HEADLESS.md` (anti-`MALFEX` / `DATA` карантин) через `-IncludeHeadless` и флаг `-IncludeManualRelay` в `df task packet`.
- Регрессионные наборы `tests/df-workflow-checks.ps1`, `tests/df-mcp-regressions.ps1`, `tests/df-cli-regressions.ps1` и проверки области/аудита worktree проходят без ошибок.
