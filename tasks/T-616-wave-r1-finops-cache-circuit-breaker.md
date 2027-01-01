# T-616: Wave R1 — FinOps budgetGate Choke-Point, Non-Blocking LocalCasCache & SQLite Circuit Breaker

- **Статус**: done
- **Ветка**: `task/T-616-wave-r1-finops-cache-circuit-breaker`
- **База**: `main @ a94015a` (Wave R0b live)
- **Закрываемые IMP**: `IMP-0341` (`DF-F03`), `IMP-0357` (`DF-PRF01`), `IMP-0352` (`DF-SYS08`).
- **Закрываемые записи долга (R1)**: 3 записи (`DEBT-024`, `DEBT-045`, `DEBT-046`), `config/remediation-debt-register.json`: `10 -> 7` (`0` оставшихся R1 записей).

## Цель
1. `IMP-0341` / `DEBT-024` (`fleet-prompt-runner.mjs`, `ai-dialog.mjs`, `spec-studio.mjs`): обязательный fail-closed FinOps `budgetGate` choke-point (`resolveFleetBudgetGate`) без дефолта `budgetGate = null`; подключение живой проверки лимита в `ai-dialog` и `spec-studio` до запуска CLI/Radar.
2. `IMP-0357` / `DEBT-045` (`cache-engine.mjs`, `cache-prefix-tools.mjs`): вынос чистых prompt/compression хелперов (Subtraction Rule `< 1100 LOC`), замена `Atomics.wait()` на async retry, индекс `idx_cas_entries_expires`, отказ от `BEGIN IMMEDIATE` на чтениях, удаление двойного `COUNT(*)` при LRU eviction и idle-TTL пул соединений.
3. `IMP-0352` / `DEBT-046` (`llm-circuit-breaker-store.mjs`, `architecture-guards.test.mjs`): перевод хранения LLM circuit breaker на `node:sqlite` (WAL, `BEGIN IMMEDIATE`, per-provider UPSERT, разовая миграция legacy JSON, NTFS DACL hardening) без `Atomics.wait()` и без потери межпроцессных обновлений.

## Зона файлов
- `config/pure-l1a-manifest.json`
- `config/remediation-debt-register.json`
- `control-center/package.json`
- `control-center/src/core/cache-engine.mjs`
- `control-center/src/core/cache-prefix-tools.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/llm-circuit-breaker-store.mjs`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/t616-wave-r1-finops-cache-breaker.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-616-wave-r1-finops-cache-circuit-breaker.md`
