# T-248 — Транзакционность StudioProfile, усиление GitHub-скриптов с mock-gh сьютом, конфиг карантина и структурированный таймаут df doctor (DF-20, A30-P2-05, CFG-03, A03-10)

Статус: in_progress

## Зона файлов

- `scripts/lib/StudioProfile.psm1`
- `scripts/github/check-squash-preflight.ps1`
- `scripts/github/merge-reviewed-pr.ps1`
- `scripts/github/verify-settings.ps1`
- `scripts/sync-project-merge-history.ps1`
- `scripts/df.ps1`
- `scripts/quality-gate.ps1`
- `tests/df-profile-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/github-merge-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-248-profile-tx-github-scripts-and-cli-timeout.md`

## Приёмка

- DF-20 (Транзакционность Invoke-DfProfileApply): В StudioProfile.psm1 сначала валидировать и атомарно записать паспорт .etalon.json (или подготовить транзакционный откат предыдущих git config значений и паспорта .etalon.json в try/catch), чтобы при сбое записи паспорта или Git-конфига состояние .git config и .etalon.json откатывалось в исходное состояние без частичного применения.
- A30-P2-05 (GitHub-скрипты и новый mock-gh тест tests/github-merge-regressions.ps1): (1) В check-squash-preflight.ps1 безопасный доступ к statusCheckRollup (CheckRun `name` vs StatusContext `context` через PSObject.Properties без StrictMode crash) и проверка workflow run path (или явная проверка detailsUrl/path при наличии); (2) В merge-reviewed-pr.ps1 НЕ глушить stderr GraphQL через `2>$null` — перехватывать stdout/stderr и при сбое выдавать санитизированную диагностику (без токенов); (3) В verify-settings.ps1 проверять `$ruleset.target -ceq 'branch'` и проверять все элементы `required_status_checks` без тихого пропуска; (4) В sync-project-merge-history.ps1 отклонять `..` в param `$Repository` (owner/repo); (5) Создать tests/github-merge-regressions.ps1 с mock-`gh` (без сетевых вызовов) для проверки всех 4 скриптов (включая StatusContext, stderr при сбое GraphQL, ruleset target != branch, path traversal in Repository). Запрещено трогать scripts/quality-gate.ps1!
- CFG-03 (Карантин из конфига в df.ps1): Убрать оставшийся хардкод `task/T-013` в scripts/df.ps1:788 и читать список recovery/quarantine-веток целиком из config/worktree-quarantine.json (quarantines + readOnlyRecoveryBranches) с безопасной валидацией схемы.
- A03-10 (Диагностируемость таймаутов df doctor): В scripts/df.ps1 (Invoke-PwshScript и обработчик `doctor`) при срабатывании WaitForExit таймаута сохранять имя зависшего этапа, санитизированную команду (без секретов/токенов) и уже выполненные проверки (`completedChecks`), а `df doctor -Release -Json` должен выдавать валидный структурированный JSON со статусом timeout / errorCode='DF_SUBPROCESS_TIMEOUT' и частичными результатами проверок вместо неструктурированного срыва.
- TDD: Расширены tests/df-profile-regressions.ps1 (откат при сбое записи .etalon.json), tests/df-cli-regressions.ps1 (A03-10 timeout JSON + CFG-03 recovery branches из config/worktree-quarantine.json), создан tests/github-merge-regressions.ps1 (mock gh E2E). Карточка tasks/T-248-profile-tx-github-scripts-and-cli-timeout.md без путей хоста.

## Реализация на стенде

- DF-20. Настройки Git готовятся во временном файле под штатной блокировкой `config.lock` или `config.worktree.lock`. Если замена паспорта завершается ошибкой, прежний Git-конфиг восстанавливается побайтно. При отказе восстановления сохраняется копия для диагностики.
- A30-P2-05. Preflight сверяет путь workflow и URL задания. Правила GitHub проверяются по целевой категории `branch` и полному списку обязательных проверок. Ошибка GraphQL включает безопасную диагностику и сверку состояния PR. Синхронизация истории отклоняет `..` в имени репозитория.
- CFG-03. `df task gc` читает точные имена карантинных веток и префиксы recovery из политики. Проекты со старой схемой без поля `readOnlyRecoveryBranches` наследуют список из конфигурации установки CLI.
- A03-10. Таймаут дочернего PowerShell-процесса в `df doctor -Release -Json` возвращает ненулевой код выхода и JSON с `status = 'timeout'`, `errorCode = 'DF_SUBPROCESS_TIMEOUT'`, `stage`, `command`, `completedChecks` и `checks`. В `command` входят фиксированные ключи запуска и имя скрипта.
- Приёмка на стенде выполняется командой из карточки выдачи. Проверки hosted GitHub выполняются на mock-ответах. Четыре сценария с реальным аудитом worktree остаются для канонического дерева.
- При канонической интеграции `tests/github-merge-regressions.ps1` подключён в `scripts/quality-gate.ps1` (требование покрытия всех `*-regressions.ps1` в `tests/quality-gate-regressions.ps1`), обновлён pinned SHA-256 `scripts/quality-gate.ps1` в `tests/quality-gate-regressions.ps1`, а все 4 live-сценария `df doctor` в `tests/df-cli-regressions.ps1` выполняются безусловно.

## TaskPacket

- req_id: DF-20, A30-P2-05, CFG-03, A03-10
- risk_profile: Full
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY
