# T-488 — Harden eval readiness, paired eval, ADR-01 recording, and M1 pilot log (E01-E05)

Статус: in_progress

## Зона файлов

- `orchestrator/src/eval/paired-context-eval.mjs`
- `orchestrator/test/paired-context-eval.test.mjs`
- `scripts/verify-v2-readiness.ps1`
- `scripts/record-adr01-eval.ps1`
- `scripts/m1-pilot-log.mjs`
- `tests/df-t488-eval-pilot-checks.ps1`
- `tests/project-forecast-regressions.ps1`
- `tasks/T-488-eval-pilot-calibration.md`

## Приёмка

- E01: `scripts/verify-v2-readiness.ps1` отклоняет `[bool]`/нечисловой `substrateScore` до приведения к `[double]`, исключает `synthetic`/`mock`/`fixture` записи, требует уникальные валидные `taskRef` и ISO-8601 `recordedAtUtc` provenance, блокируя `READY_FOR_OWNER_REVIEW` при дублях или пропуске provenance; также проверяет наличие `export function evaluatePairedContextRuns` в `paired-context-eval.mjs`. Режим без `-BaselinePath` остаётся полностью совместим с `quality-gate.ps1` и `tests/quality-gate-regressions.ps1:1924`.
- E02: `orchestrator/src/eval/paired-context-eval.mjs` требует полного покрытия `substrateScore` (`minSubstrateCoverage = 1.0`), уникальных `taskId`, минимального `candidatePassRate >= 0.80`, ограничения `costDeltaUsd <= 0` и `humanReworkDeltaMinutes / n <= 5`. Аудит-кейс (0% pass rate, +$2970, +18000 мин, 1/30 substrate) отклоняется (`autonomyEligible: false`); все 5 существующих тестов `P12` проходят.
- E03: `scripts/record-adr01-eval.ps1` допускает отрицательный `-WallSecondsSaved` (`[-100000, 100000]`), отклоняет `[bool]`/нечисловой `substrateScore`, записывает `synthetic = false` и `provenance = 'adr01-cli'`, считает `meanTokenDeltaPct`/`meanWallSecondsSaved` и использует межпроцессную файловую блокировку (с проверкой владельца/stale recovery) при read-modify-write.
- E04: `scripts/m1-pilot-log.mjs` использует межпроцессную блокировку `${logPath}.lock`, UUID-имя `.tmp` с Windows retry (`EPERM`/`EBUSY`) и требует `counterbalanced === true` (`manual-first`/`m1-first`) для `status: 'ACCEPTED'`.
- E05: `scripts/m1-pilot-log.mjs` не подставляет `0` при отсутствии `--dropped` (хранит `null`, блокирует `ACCEPTED`), переводит `status` в fail-closed разбор (`M1_CORRUPT_LOG_FILE` при повреждённом JSON / неверной схеме) и отклоняет пропущенные значения флагов в `parseCliArgs`.
- Проверка: `node --test orchestrator/test/paired-context-eval.test.mjs`, `tests/project-forecast-regressions.ps1` (включая `tests/df-t488-eval-pilot-checks.ps1`), `scripts/verify-v2-readiness.ps1 -Json`, LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
