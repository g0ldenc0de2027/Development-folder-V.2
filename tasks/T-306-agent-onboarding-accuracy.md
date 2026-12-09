# T-306 — Актуальные инструкции агента и границы проверок

Статус: in_progress

## Зона файлов

- `.github/workflows/quality-gate.yml`
- `tests/quality-gate-regressions.ps1`

- `AGENTS.md`
- `README.md`
- `docs/QUICK-START-AGENT.md`
- `docs/handoff.md`
- `orchestrator/src/scheduler/dag-scheduler.mjs`
- `orchestrator/src/scheduler/resource-governor.mjs`
- `orchestrator/test/scheduler-dag-and-cr.test.mjs`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tests/df-docs-and-gc-regressions.ps1`
- `tasks/T-306-agent-onboarding-accuracy.md`

## Приёмка

- REQ-04. Справочники покрывают команды CLI и отслеживаемые каталоги верхнего уровня. В Quick Start есть путь к локальному ARBITER и тестам Desktop. Статус локального ядра согласован с действующей спецификацией.
- REQ-05. Инструкция различает staged-only проверку `pre-commit`, ручную сверку области на этапе commit и проверку закоммиченных путей в `pre-push` и CI.
- REPO-SEC-11. Документация явно ограничивает планировщик расчётом назначений. В текущем `df orch` доступны локальные операции с леджером. Общий межпроцессный допуск к запуску остаётся открытым критерием для автономной диспетчеризации.

- DF-24. ТЗ и состояние релиза сверяются с текущим каталогом CLI и объявленным MCP-каталогом, включая число базовых и оркестрационных инструментов.

- REPO-SEC-17. Hosted CI проверяет минимальную версию Node из `orchestrator/package.json` и общей runtime-политики до запуска тестов ARBITER. Проверки границы выполняют фактический шаг workflow с синтетическими версиями Node.

## Доказательства

База `1bd3683`. `df help -Json` перечислил 18 команд, а `git ls-tree -d --name-only HEAD` выдал 15 отслеживаемых каталогов верхнего уровня. Все команды и каталоги упомянуты в handoff. `df orch init` и `df orch status -Json` прошли на временном леджере. `npm --prefix desktop test` прошёл. Сверены вызовы `task-worktree-audit.ps1` и `verify-task-scope.ps1` из хуков и CI.

Четыре процесса Node 24.22.1 с одинаковым синтетическим лимитом 8 получили по 8 назначений из 12 предложенных. Воркеры не запускались. Шесть регрессий планировщика прошли. Для проверки общего допуска нужна поддерживаемая точка диспетчеризации и тест четырёх конкурентных писателей, где суммарно регистрируется не более восьми активных запусков.

На Windows 11 26H2 и PowerShell 7.6.11 предыдущий шаг CI запускал тесты на синтетической версии Node 22.12.99. Исправленный шаг отклоняет её перед npm test, принимает объявленную минимальную и следующую стабильную основные версии и отклоняет prerelease минимальной. Штатный тест ARBITER на Node 24.22.1 прошёл 45 из 45 случаев. YAML проверен закреплённым actionlint 1.7.12. [История node:sqlite](https://nodejs.org/download/release/v22.13.0/docs/api/sqlite.html)
