# T-563 — Xiaomi MiMo Infinite-Loop / Hang Guard (Live Config + Runtime Circuit Breaker)

- **Статус**: `done`
- **Ветка**: `task/T-563-mimo-loop-guard`
- **Цель**: Устранить первопричину зависаний Xiaomi MiMo (`mimo-v2.6-flash`, инцидент `task-5009.log`: 837 NDJSON-событий, 109 ходов, 598 вызовов инструментов, 27 рекурсивных `actor`-субагентов, 137 вызовов `bash`, 8.92M токенов) сразу на 3 уровнях: живой конфиг `mimocode.jsonc` (`steps`, `compaction.max_context`, запрет `actor`/`task`/`bash`/`doom_loop`), рантайм NDJSON circuit breaker в `improvement-inspector-runner.mjs` / `fleet-prompt-runner.mjs` (`CLI_LOOP_GUARD`, `exitCode: 125`) и регрессионные тесты + замок Auto-Calibrate.

## Зона файлов

- `tasks/T-563-mimo-loop-guard.md`
- `tasks/INDEX.md`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/mcp-hygiene-installer.test.mjs`

## Критерии приёмки

- [x] Живой `%USERPROFILE%\.config\mimocode\mimocode.jsonc` защищён (`compaction.max_context: "250K"`, `agent.{plan,explore,build,inspector}` с жёсткими `steps` и `deny` на `actor`/`task`/`bash`/`doom_loop`) и подтверждён живыми пробами `mimo run`.
- [x] `buildInspectorInvocation` для `mimo` задаёт `loopGuard: { maxSteps: 8, maxSameToolLoop: 4, forbidSubagentSpawn: true }` и `closeStdin: true` (сохраняя `--agent plan`).
- [x] `runWithStdin` / `defaultCliExecutor` разбирают поток NDJSON построчно и мгновенно убивают дерево процесса при превышении `maxSteps`, повторе одинакового `tool_use` или попытке запуска `actor`/`task` (`exitCode: 125`, `stderr: LOOP_GUARD: ...`).
- [x] `runFleetPrompt` мапит `exitCode === 125` на `errorCode: 'CLI_LOOP_GUARD'`.
- [x] Регрессионные тесты в `improvement-journal.test.mjs` (реальные child-process тесты circuit breaker + `callID` дедупликация + `CLI_LOOP_GUARD`) и `mcp-hygiene-installer.test.mjs` (сохранение `agent`/`compaction` при обновлении `mimocode.jsonc`) проходят.
- [x] Урок зафиксирован в Auto-Calibrate (`ac.cmd capture` + `ac.cmd lock`), `ds:check`, `ds:audit`, `build`, `control-center` тесты, `verify-task-scope.ps1`, pre-push и Hosted CI зелёные.
