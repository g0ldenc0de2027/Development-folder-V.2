# GitHub workflow

## Режим репозитория
Репозиторий публичный по решению владельца ради GitHub Free. Не помещайте сюда секреты, личные данные или приватные материалы. Публичность не является механизмом контроля доступа.

main — защищенная интеграционная ветка. Изменения вносятся PR. Merge method — squash. Workflow запускает один job `quality-gate` на каждый PR без path filters; live ruleset строго требует этот check от GitHub Actions и проверяет актуальность ветки. Прикладной код и эксперименты ведутся в отдельных task branches/worktrees.

## Первичная загрузка пустого remote

До появления `main` PR создать некуда, поэтому для чистого bootstrap допускается ровно один initial root commit на `main` — это одноразовое исключение владельца.

Владелец принимает содержимое единственного root commit. В чистом рабочем дереве на `main` настройте hooks через `scripts/github/configure-local.ps1`. Привяжите push к полному SHA проверенного коммита в этой команде PowerShell.

```powershell
$env:DF_APPROVED_BOOTSTRAP_SHA = '<проверенный полный SHA>'
try {
    git push origin refs/heads/main:refs/heads/main
} finally {
    Remove-Item Env:DF_APPROVED_BOOTSTRAP_SHA -ErrorAction SilentlyContinue
}
```

Hook принимает только создание `refs/heads/main` из одноимённой локальной ветки с этим SHA. Он сверяет оба URL `origin` с `config/github/repository.json`, проверяет отсутствие родителя у коммита и убеждается, что `git ls-remote origin` проходит без единой строки. Локальный аудит рабочих деревьев, проверка авторства коммита и полный quality gate обязательны. Доступность пустого remote и неизменность локального состояния сверяются ещё раз после quality gate. Фактическое создание ref контролирует GitHub. Состояние остальных удалённых refs подтверждается на момент последнего чтения, поэтому bootstrap выполняйте одним процессом.

Если активный ruleset отклоняет initial root push из-за требования PR, не отключать и не ослаблять ruleset, не добавлять bypass actor и не повторять push другими способами. Зафиксировать отказ и остановиться для решения владельца. После создания `main` любой следующий push в неё разрешён только через PR.

## Рабочий цикл
1. Из чистого linked worktree запустите pwsh -NoLogo -NoProfile -File scripts/task-worktree-audit.ps1 -Mode Audit. Продолжайте только при exit 0; проверка охватывает все зарегистрированные worktree и игнорируемые .vs.
2. Обновите origin/main и создайте отдельную ветку `task/T-NNN` либо `task/T-NNN-<lowercase-hyphenated-slug>` от подтвержденного origin/main. Для параллельных задач используйте отдельные git worktrees.
3. До изменений зафиксируйте scope файлов и критерии задачи в карточке. Не расширяйте scope молча.
4. Меняйте только свою зону. До commit просмотрите весь staged и unstaged diff, статус, секреты и тесты.
5. Создайте commit в task branch. Локальный pre-push разрешает только текущую ветку `task/T-NNN` или `task/T-NNN-<lowercase-hyphenated-slug>` в одноимённую remote branch; scope guard связывает её с карточкой по ID. Tags, deletion и non-fast-forward блокируются. Hook проверяет фактический SHA из Git относительно подтверждённого SHA основной ветки на GitHub, читает карточку из отправляемого коммита и требует чистое дерево. Если локально отсутствует объект подтверждённой базы, обновите данные через fetch и повторите проверку. Проверка scope предотвращает случайный смешанный diff; scope подтверждается отдельно от независимого review по процедуре ниже. Рабочая процедура требует отправлять только в проверенный `origin`.
6. Откройте PR в main. Зафиксируйте head SHA и base SHA, отдельно — merge-result SHA, на котором прошел CI. Независимое review привязывается к текущему head SHA. Изменение head или base требует нового CI/review.
7. Слияние выполняется только если quality-gate обязателен в live ruleset и зелен на текущем merge-result для неизменившихся head/base SHA, unresolved threads отсутствуют, scope принят и нужное review завершено.
8. После merge удалите локальный worktree штатной командой Git только когда он чист и больше не нужен; сохраните короткий handoff.

Scope guard не создаёт изоляцию ОС и не аутентифицирует владельца карточки. Объём изменений проверяется отдельно; изменения границы доверия принимает только владелец. Настроенный hook можно обойти владельцу или другому процессу с теми же правами; локальная политика не является server enforcement.

pre-commit и pre-push запускают тот же глобальный audit. Изменения в соседних деревьях блокируют commit/publish; автоматического удаления, reset, clean и stash нет. После interruption сначала восстановите handoff и проверьте worktree. Bare admin repository не используйте для git status.

## Переносимые канонические Git hooks (`<git-common-dir>/hooks/`)

Чтобы любой worktree (включая старые ветки без актуального `.githooks/`) всегда исполнял канонические правила `main` и не ломался при переносе каталога на другой диск или ПК, `scripts/github/configure-local.ps1` через `scripts/github/install-portable-hooks.ps1` снимает `core.hooksPath` и устанавливает переносимые POSIX `sh`-shims (`pre-commit`, `commit-msg`, `pre-push`, `pre-auto-gc`) в общий `<git-common-dir>/hooks/`.

- Shims не содержат абсолютных путей: при каждом вызове они через `git worktree list --porcelain` находят канонический worktree ветки `refs/heads/main` (либо primary non-bare worktree при отсутствии bare-admin), отклоняют `reparse point` / symlink и делегируют исполнение в `<main>/.githooks/<hook>`.
- Канонические `.githooks/pre-commit` и `.githooks/pre-push` запускают `verify-git-hook-context.ps1`, `task-worktree-audit.ps1`, `verify-git-identity.ps1` и `configure-local.ps1` из своего канонического корня относительно вызываемого worktree `-RepositoryRoot` (а при отсутствии `config/worktree-quarantine.json` в старом worktree используют канонический файл из `main`).
- После проверки контекста Git `pre-commit` запускает канонический `verify-runtime.ps1 -Quiet`. При несоответствии действующей матрице коммит прерывается до аудита worktree, проверки идентичности и сканирования индекса.
- После проверки контекста, worktree и идентичности `pre-commit` запускает `scan-git-objects.ps1 -StagedOnly`. Он проверяет байты изменённых blobs в индексе, выбранном Git для этой попытки, включая временный индекс `git commit -a` и коммитов с путями. Изменения, оставшиеся только в рабочем дереве, по-прежнему проверяет собственное правило чистоты worktree.
- Сканер коммита работает офлайн по закреплённому архиву Gitleaks в стандартном локальном кэше quality gate. При отсутствии архива запустите полный `pwsh -NoProfile -File scripts/df.ps1 gate -Full` со стандартным кэшем, чтобы загрузить и проверить инструмент. Находка или ошибка сканирования останавливает создание коммита. Вывод содержит код ошибки или число находок. Если в индекс попал реальный секрет, удалите его из staged-изменений и отзовите в системе-источнике. `git add` уже мог записать blob в базу объектов.
- Проверка индекса дополняет сканирование файлов и полной базы объектов в quality gate. Сканер индекса проверяет проекцию байтов изменённых blobs по встроенным правилам Gitleaks.
- При публикации `task-worktree-audit.ps1` проверяет исходную и целевую ветку по структурированному JSON. Правила восстановления из текущего worktree дополняют канонические правила. Повреждённая конфигурация блокирует публикацию. Описание причины хранится как текст JSON и может содержать разделители.
- Запускайте `pwsh -NoLogo -NoProfile -File scripts/github/install-portable-hooks.ps1 -VerifyOnly` из нужного worktree. Команда проверяет итоговую конфигурацию `core.hooksPath` для этого вызова и побайтовое соответствие общих диспетчеров шаблонам.
- Чтобы дополнительно проверить четыре канонических файла `.githooks`, запустите ту же команду из worktree ветки `main` с `-TrustedMainSha <полный_SHA>`. Возьмите SHA из независимо проверенного результата слияния на GitHub. Команда требует совпадения HEAD и читает Git-объекты без подмены через replace refs. Результат относится к проверенным файлам и конфигурации на момент запуска.
- Перед обновлением task ref `pre-push` проверяет действующий `core.hooksPath` текущего worktree, общие диспетчеры и канонические хуки `main`. База сверки — SHA, полученный от GitHub при проверке идентичности. Контроль выполняется до проверок задачи и перед завершением хука. После обновления `main` сначала установите актуальные диспетчеры штатной командой.
- Путь к общей папке Git читается как UTF-8 независимо от кодовой страницы консоли Windows. Проверка поддерживает кириллицу в пути, не ослабляя проверку самого пути и содержимого хуков.
- При переносе всего каталога достаточно выполнить `git worktree repair` без перенастройки hooks.

## Git maintenance и all-object secret scan

Любой `gc`, `prune`, `repack`, `maintenance run` и `reflog expire` выполняется только через `scripts/invoke-git-maintenance.ps1`. Wrapper сначала запускает `scripts/scan-git-objects.ps1` и только после PASS выполняет фиксированную maintenance-команду; находки или ошибки инвентаризации, чтения, экспорта либо Gitleaks блокируют maintenance fail-closed.

Scanner перечисляет все объекты через `git --no-replace-objects cat-file --batch-all-objects`, проверяет OID, тип и размер, затем экспортирует raw payload binary-exact. OID дополнительно связывается с payload хешем `<type> <size>\0<payload>`. Все проекции объединяются в один scan-stream с OID/type/size-заголовками и NUL-to-LF заменой: Gitleaks проверяет один обычный текстовый файл, поэтому не может пропустить отдельный объект как распознанный archive/application file. Длина stream проверяется против суммы заголовков и payload. Attestation содержит counts, object format, projection и результат, но не секреты и не абсолютные рабочие пути.

Переданный или загруженный бинарник Gitleaks проверяется по pinned archive и SHA-256; выполняется только копия, извлечённая из проверенного archive. `GITLEAKS_CONFIG` и `GITLEAKS_CONFIG_TOML` не наследуются, `.gitleaksignore` изолируется пустым файлом, `gitleaks:allow` не подавляет находки, archive-depth установлен в 100, а `--max-target-megabytes` рассчитывается в десятичных мегабайтах не ниже фактической длины stream. Общий 600-секундный deadline покрывает все Git subprocesses и batch reads; при timeout Git process завершается принудительно, а cleanup удаляет raw payloads. JSON report обязателен и валидируется даже при exit 0. Пустой, отсутствующий, `null` или несовместимый с exit code report блокирует maintenance fail-closed.

Unreachable/dangling объекты не считаются повреждением: они входят в scan, а удаление выполняется отдельно и только после решения владельца. `configure-local.ps1` отключает implicit maintenance (`gc.auto=0`, `maintenance.auto=false`), закрепляет `gc.pruneExpire=2.weeks.ago` и проверяет наличие `pre-auto-gc`; hook сначала проверяет Git hook context и отклоняет `GIT_OBJECT_DIRECTORY`/`GIT_ALTERNATE_OBJECT_DIRECTORIES` и иные недопустимые `GIT_*` overrides, затем допускает автоматический GC только при отсутствующем или каноническом `gc.pruneExpire=2.weeks.ago` и блокируется при находках или ошибках scan. Git может вернуть exit 0 после abort hook, поэтому оператор проверяет сообщение hook и отсутствие нового pack/изменение объектов, а не только exit code. Wrapper также отклоняет explicit object-store overrides, принудительно задаёт `gc.pruneExpire=2.weeks.ago` для всех maintenance-команд, а `prune` дополнительно получает явный `--expire=2.weeks.ago`, поэтому mutable local config не отменить grace period. Операция `reflog-expire` использует `--all` и фактически удаляет старые entries во всех refs. Ошибки восстановления environment агрегируются с основной ошибкой. Это не заменяет запрет параллельного explicit maintenance. Произвольные Git-команды wrapper не принимает. Успешный scan не доказывает отсутствие секретов вне покрытия правил Gitleaks и не заменяет review.

```powershell
pwsh -NoLogo -NoProfile -File scripts/scan-git-objects.ps1 -AttestationPath '<внешний-каталог>/git-object-scan.json'
pwsh -NoLogo -NoProfile -File scripts/invoke-git-maintenance.ps1 -Operation prune
```

## Соло-владелец, независимое review и граница доверия

Владелец решил не добавлять внешний GitHub App и оставить себя корнем доверия. В live ruleset число обязательных human approvals равно нулю, а CODEOWNERS review выключен (файл `.github/CODEOWNERS` добавлен для явной разметки владения, но в solo no-App режиме не является принудительным серверным гейтом). Поэтому действует организационный merge gate: отдельное решение о приёмке точного PR diff. GitHub этот gate не обеспечивает.

Для обычных PR владелец может делегировать решение о приёмке scope. Делегат сверяет точный diff, ожидаемый объём, отчёт независимого от автора проверяющего и обязательный CI. После этого делегат отдельно фиксирует своё решение для пары head/base и указывает проверенный merge-result и run ID. Решение не выдаётся за подтверждение владельца или GitHub-native approval. При изменении head или base прежняя приёмка неприменима. При сомнении в пределах полномочий делегат не сливает PR.

PR может изменить собственное определение workflow или quality gate, после чего успешно выполнить уже изменённый gate. Зелёный check сам по себе не доказывает, что проверяемый механизм не был ослаблен в том же PR. Перед merge владелец вручную просматривает точный diff workflow, quality-gate scripts, pinned tools и правил; CI и независимый отчёт проверяются для неизменившихся head/base SHA.

Если diff меняет workflow, gate, закреплённые инструменты, защитные правила или сам порядок приёмки или слияния PR, заполните раздел о контролях в шаблоне PR. Укажите затронутые файлы, точный head, ссылку на независимое ревью и подтверждение владельца. Для этих изменений делегированной приёмки недостаточно. При смене head или base свидетельство обновляется.

Остаточный риск принят владельцем для no-App режима: нет отдельной технически независимой стороны, которая блокирует ослабление gate. Решение не следует описывать как серверное обязательное owner approval. Независимое AI review — отдельное свидетельство, не GitHub-native approval и не решение о приёмке. Для изменений защитных контролей и порядка приёмки или слияния PR решение принимает владелец.

## Checks и SHA

Для каждого pull_request перед основным gate отдельный шаг проверяет фактический checkout:
HEAD должен совпасть с github.sha события, а commit — иметь ровно двух родителей в порядке
base SHA, затем head SHA из payload PR. Ошибка или отсутствие commit блокирует hosted check.
Локальный запуск не имеет event payload и выполняет синтетические регрессии валидатора.

Эта проверка подтверждает tuple конкретного CI-run, но не защищает от изменения PR самого
workflow или валидатора. Перед merge владелец вручную проверяет diff этих файлов; no-App
модель сохраняет этот организационный контроль.

Bootstrap этап выполнил первый hosted run: `quality-gate` теперь является обязательным status check ruleset от GitHub Actions App `15368`, с `strict_required_status_checks_policy=true`. После изменений workflow или live ruleset повторно прочитайте настройки через verifier. Не считайте skipped, отсутствующий check, устаревший SHA или чужой workflow успешным gate. Job всегда запускается, в том числе при изменениях только документации.

## Разбор ошибок
- Ошибка workflow: исправьте причину новым коммитом, дождитесь CI на новом SHA.
- Ошибка review: исправьте в той же задаче, review запускается заново на новом SHA.
- Неясное авторство/посторонние файлы: остановитесь; не коммитьте и не отправляйте смешанный diff.
- Ошибка GitHub auth: проверьте gh auth status; не запрашивайте и не печатайте token.
- Workflow `github-rules-drift` ежедневно в 04:27 UTC и при ручном запуске на `main` проверяет фактические правила ветки. `verify-settings.ps1 -ActiveMainRulesOnly -RequireStatusCheck` сверяет требования к PR, защиту от удаления и force push, линейную историю и обязательный `quality-gate` с источником статуса. Задание использует стандартный токен Actions с правом чтения. Недоступный API и расхождения приводят к ошибке задания.
- Для полной сверки настроек репозитория, списка исключений ruleset и прав Actions запустите `pwsh -NoProfile -File scripts/github/verify-settings.ps1 -RequireStatusCheck` под учётной записью владельца. Намеренное отклонение оформите решением.

## Squash через GraphQL с явным noreply

1. Сверьте репозиторий, авторизованный аккаунт, пару head/base из документированной приёмки scope и независимого ревью, обязательный quality-gate на точном merge-result и отсутствие незакрытых обсуждений.
2. Вызовите GitHub GraphQL mergePullRequest с mergeMethod SQUASH, pullRequestId, expectedHeadOid проверенной ветки и authorEmail с подтверждённым ID-based noreply владельца. Сразу перед вызовом заново сверяйте base. API защищает от смены head через expectedHeadOid, а актуальность относительно main обеспечивает strict required check.
3. После вызова заново прочитайте статус PR и итоговый коммит. Единственный родитель squash-коммита должен совпадать с принятым base, дерево — с проверенным merge-result, автор — с ожидаемым noreply. При несовпадении зафиксируйте уже выполненное слияние и расхождение без вывода адреса. Если исход операции неизвестен, сначала уточните статус PR. Автоматического повтора мутации нет.
4. Обновите чистую локальную main через fetch и merge --ff-only. Зафиксируйте результат CI на main отдельно от проверки PR.

Процедура подтверждена на PR #5: squash a6ef3d83094b59167e83b3766e6e8a4e7cca000e, домен автора users.noreply.github.com, CI main #44510196124 SUCCESS. Справка: https://docs.github.com/en/graphql/reference/pulls#mergepullrequestinput
## Проверка закрытия задачи

После squash-слияния проверьте закрытие той же связкой SHA и run ID, которая прошла preflight. Приложите результат к протоколу приёмки задачи после слияния.

```powershell
pwsh -NoProfile -File scripts/df.ps1 task audit -HostedEvidence -TaskId $taskId `
    -Number $prNumber -HeadSha $headSha -BaseSha $baseSha -MergeResultSha $mergeResultSha -RunId $runId -Json
```

Команда сверяет успешный job и SHA из его журнала, PR и ветку задачи, состав файлов PR, закрытый статус опубликованной карточки, родителя squash и совпадение его дерева с тестовым слиянием. Источники данных — GitHub API и журнал Actions. Недоступные или противоречивые доказательства дают ненулевой код. Прежний локальный `df task audit` проверяет рабочие деревья и состояние карточек без обращения к GitHub.

Если карточка закрыта позже отдельным PR, добавьте `-ClosureSha $closureSha` с SHA опубликованной ревизии, содержащей закрытую карточку. Команда сохраняет проверку исходного PR и его CI. Она отдельно сверяет цепочку предков от исходного squash через ревизию закрытия до зафиксированной вершины GitHub `main` и читает ту же карточку по SHA закрытия. JSON содержит `closureSha` и `mainSha`. Без этого параметра карточка читается из squash исходной задачи.

### Формат коммитов и текстовых файлов

После обновления канонического worktree запустите `scripts/github/install-portable-hooks.ps1`, чтобы установить диспетчер commit-msg. Хук проверяет заголовок Conventional Commits и пропускает стандартные merge, revert и autosquash-сообщения Git. Автор коммита с участием ИИ добавляет `Assisted-by` с именем и моделью. Полный quality gate проверяет окончания строк в индексе и рабочей копии с учётом Git-атрибутов.
