# T-229 — Патч-релиз 1.0.0-v3.14.1 и синхронизация состояния

Статус: done

## Зона файлов

- `tasks/T-229-patch-release-v3-14-1.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## TaskPacket

- **req_id:** FR-229
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 40
- **max_retries:** 2
- **budget_usd:** 3.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- Версия продукта синхронизирована на `1.0.0-v3.14.1` в `scripts/df.ps1`, `scripts/lib/DfMcp.psm1`, `tests/df-cli-regressions.ps1`, `CHANGELOG.md`, `README.md`, `docs/handoff.md` и `spec/СОСТОЯНИЕ.md`.
- В `CHANGELOG.md`, `README.md`, `docs/handoff.md` и `spec/СОСТОЯНИЕ.md` отражены результаты `T-228` (PR #215), сквозного пилота `pilot-orders-v314` (`G4 -> Merge -> G6 -> HANDED_OVER`), промоушен в `Knowledge_Base` PR #44 и актуальные счётчики Dual-KB (`25` локальных / `8` общих записей).
- `df doctor -Release -Json` проходит `12/12` проверок с паритетом `1.0.0-v3.14.1`.
