# T-306 — Актуальные инструкции агента и границы проверок

Статус: in_progress

## Зона файлов

- `tests/desktop-installer-checks.ps1`

- `scripts/df.ps1`
- `scripts/lib/TaskCard.psm1`
- `tests/df-cli-regressions.ps1`

- `config/project-profiles.json`
- `config/runtime-support.json`
- `control-center/.npmrc`
- `control-center/README.md`
- `control-center/package.json`
- `control-center/package-lock.json`
- `desktop/.npmrc`
- `desktop/package.json`
- `desktop/package-lock.json`
- `orchestrator/.npmrc`
- `orchestrator/package.json`
- `orchestrator/package-lock.json`
- `scripts/install-control-center.ps1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/verify-npm-quarantine.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-handover-regressions.ps1`

- `scripts/quality-gate.ps1`
- `scripts/verify-npm-lockfiles.ps1`
- `docs/development.md`

- `scripts/lib/DfMcp.psm1`
- `tests/df-mcp-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`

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

- REQ-12. `df task audit` показывает закрытые отслеживаемые карточки без заполненного раздела приёмки в тексте и JSON. Вывод совместим с историческими заголовками. Результат аудита рабочих деревьев и код выхода при замечании сохраняются.

- Карантин новых npm-релизов. Управляемые npm-пакеты используют `min-release-age=7` и npm 11.15.0 или новее. Гейт и установщик сверяют действующую настройку. Новые проекты `ts-web` закрепляют pnpm и используют строгое окно в `pnpm-workspace.yaml`. Офлайн-аудит распознаёт настройки обоих менеджеров, а старый ключ npm считается неподтверждённым.

- REPO-SEC-19. Гейт сверяет manifest и v3 lockfile для Desktop и ARBITER. Допускаются пакеты без зависимостей. При добавлении зависимости требуется запись с проверяемым SHA-дайджестом. Hosted CI вызывает `npm ci` перед `npm test` для обоих пакетов.

- REQ-12. `task_get_context` читает списки из исторического и текущего разделов приёмки и отдаёт текущий раздел при наличии обоих. Русское и английское руководства сверяют полный список MCP-инструментов с реестром.

- REQ-04. Справочники покрывают команды CLI и отслеживаемые каталоги верхнего уровня. В Quick Start есть путь к локальному ARBITER и тестам Desktop. Статус локального ядра согласован с действующей спецификацией.
- REQ-05. Инструкция различает staged-only проверку `pre-commit`, ручную сверку области на этапе commit и проверку закоммиченных путей в `pre-push` и CI.
- REPO-SEC-11. Документация явно ограничивает планировщик расчётом назначений. В текущем `df orch` доступны локальные операции с леджером. Общий межпроцессный допуск к запуску остаётся открытым критерием для автономной диспетчеризации.

- DF-24. ТЗ и состояние релиза сверяются с текущим каталогом CLI и объявленным MCP-каталогом, включая число базовых и оркестрационных инструментов.

- REPO-SEC-17. Hosted CI проверяет минимальную версию Node из `orchestrator/package.json` и общей runtime-политики до запуска тестов ARBITER. Проверки границы выполняют фактический шаг workflow с синтетическими версиями Node.

## Доказательства

База `1bd3683`. `df help -Json` перечислил 18 команд, а `git ls-tree -d --name-only HEAD` выдал 15 отслеживаемых каталогов верхнего уровня. Все команды и каталоги упомянуты в handoff. `df orch init` и `df orch status -Json` прошли на временном леджере. `npm --prefix desktop test` прошёл. Сверены вызовы `task-worktree-audit.ps1` и `verify-task-scope.ps1` из хуков и CI.

Четыре процесса Node 24.22.1 с одинаковым синтетическим лимитом 8 получили по 8 назначений из 12 предложенных. Воркеры не запускались. Шесть регрессий планировщика прошли. Для проверки общего допуска нужна поддерживаемая точка диспетчеризации и тест четырёх конкурентных писателей, где суммарно регистрируется не более восьми активных запусков.

На Windows 11 26H2 и PowerShell 7.6.11 предыдущий шаг CI запускал тесты на синтетической версии Node 22.12.99. Исправленный шаг отклоняет её перед npm test, принимает объявленную минимальную и следующую стабильную основные версии и отклоняет prerelease минимальной. Штатный тест ARBITER на Node 24.22.1 прошёл 45 из 45 случаев. YAML проверен закреплённым actionlint 1.7.12. [История node:sqlite](https://nodejs.org/download/release/v22.13.0/docs/api/sqlite.html)

Шаг CI проверяет запуск npm в рабочем каталоге с квадратными скобками. Путь к пакету передаётся буквально.

REQ-11 и REQ-12. На Windows 11 26H2 и PowerShell 7.6.11 исходный MCP-тест отклонил синтетическую старую карточку: критерии исчезали при чтении. После правки прошли оба варианта заголовка, нумерованные критерии с переносом, граница раздела и приоритет текущего заголовка. `tests/df-mcp-regressions.ps1` и `tests/df-docs-and-gc-regressions.ps1` завершились кодом 0. Оба справочника сверены с действующим каталогом из 34 инструментов.

REPO-SEC-19. Прежние шаги ARBITER и Desktop выполняли npm test на фикстуре с объявленной зависимостью и отсутствующей записью в lockfile. Штатная регрессия после правки подтверждает сверку v3 lockfile, отказ для отсутствующих и некорректных дайджестов, а также остановку до тестов при ненулевом коде npm ci. Проверены оба реальных lockfile без зависимостей, 27 регрессий защищённой загрузки и actionlint 1.7.12.

Карантин. В локальном синтетическом реестре прежний ключ npm выбрал релиз суточной давности. npm 12.2.1 и pnpm 11.20.0 с новой конфигурацией выбрали достаточно старую версию и отказали точному запросу свежей. npm ci --dry-run с заранее созданным lockfile оставил зафиксированную версию. Проверяющий скрипт принял эффективное окно 7 дней в трёх npm-пакетах и отклонил пониженный порог, before и исключение через переменные среды. Регрессии DepsAudit, фабрики, Handover и quality gate прошли.

REQ-12. В исходном JSON df task audit отсутствовал результат проверки приёмки, хотя в локальном main есть закрытые карточки без такого раздела. Теперь проверяются отслеживаемые карточки done и merged. Пустой раздел и отсутствие раздела дают замечание. Исторический заголовок с текстом приёмки проходит. На Windows 11 26H2 и PowerShell 7.6.11 прошли df-cli-regressions.ps1 и df-mcp-regressions.ps1. Текст и JSON проверены отдельно.

Уточнённые заголовки приёмки распознаются общим модулем. Для T-125 и T-292 подтверждён текст приёмки. Прошли CLI и MCP. Тестовая установка Control Center теперь переносит проверяющий скрипт и .npmrc. Автономный экспорт без runtime-support.json отдельно подтвердил эффективные семь дней при первоначально заданном минимуме npm 11.10.0.

На GitHub Actions для T-306 гейт остановился на версии npm, поставляемой раннером. На npm 11.10.0 `min-release-age=7` преобразуется в `before` и штатная проверка эффективной конфигурации отклоняет результат. На npm 11.15.0 и 11.17.0 сохранены `min-release-age=7` и `before=null`. Минимум синхронизирован на 11.15.0, а CI до гейта устанавливает 11.17.0 со сверкой SHA-512. Повреждённый архив отклонён до распаковки. На Node.js 22.23.5 и npm 11.17.0 прошли карантин трёх пакетов и установка Control Center со сборкой и 36/36 тестами. Порог 11.15.0 отдельно подтверждён штатной проверкой трёх пакетов.
