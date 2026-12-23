# Локальная и общая база знаний / Local and shared knowledge

## Быстрый старт

Встроенная справка: `Get-Help ./scripts/kb.ps1 -Full`.

Из корня task worktree на проверенной Windows 11 x64 GA 26H2/build 26300, ветка `ge_release`, с PowerShell 7.6 LTS не ниже 7.6.10:

~~~powershell
pwsh -NoProfile -File scripts/kb.ps1 check
pwsh -NoProfile -File scripts/kb.ps1 search -Query 'переносимость'
pwsh -NoProfile -File scripts/kb.ps1 get -Id local-first
pwsh -NoProfile -File scripts/kb.ps1 context -Id local-first
pwsh -NoProfile -File scripts/kb.ps1 doctor
pwsh -NoProfile -File scripts/kb.ps1 capture -Title 'Наблюдение' -Text 'Проверить новый сценарий' -Source 'test:example' -Scope 'example' -Author 'operator' -Runtime 'local'
~~~

CLI возвращает JSON в stdout, короткий код ошибки в stderr и exit 1 при отказе.
Check проверяет catalog, hashes и локальную поставку RULES, а не истинность записей.
Search — буквальный поиск без учёта регистра и морфологии. Пустой результат содержит records: [] и totalMatches: 0. Если get не нашёл запрошенный ID, он возвращает KB_NOT_FOUND. Doctor проверяет путь общей БЗ, идентификатор коллекции и согласованность закреплённых правил. Для поддерживаемого каталога `federatedScopeCheck` сообщает результат проверки значений `scope` (`valid`, `invalid` или `not_checked`), а `federatedInvalidScopeCount` — число обнаруженных несовместимых значений. Это отдельная проверка метаданных для федеративного поиска.
Get/search исключают withdrawn и superseded по умолчанию; явный -IncludeWithdrawn
предназначен для исторического чтения, а не текущей рекомендации. Search сообщает
общее число совпадений, число выданных записей и `truncated`; результат сверх `-Limit`
не следует принимать за полный список.
`search -Compact` возвращает в `result.records` только поля `id`, `kind`, `title`, `status` и `contentSha256`. Поле `result.representation` равно `compact`, а `result.returned` содержит число записей в ответе с учётом лимита. Для другой команды включённый `-Compact` даёт `KB_COMPACT_SEARCH_ONLY`, а явно переданный `-Compact:$false` даёт `KB_OPTION_NOT_SUPPORTED`.
Тело выбранной записи читается через `get -Id`. Если хеш изменился, повторите поиск. Полный поиск используется по умолчанию.
Context возвращает весь выбранный набор записей или завершается с `KB_CONTEXT_RECORD_LIMIT`;
частичный контекст не выдаётся как полный. По умолчанию `-Limit` равен 100, максимум — 1000.
Context включает index, все закреплённые модули, карту охвата и выбранные записи; при превышении -MaxBytes (UTF-8 байты JSON, включая завершающий LF) отказ
KB_CONTEXT_LIMIT. По умолчанию бюджет 128 KiB, диапазон 512–262144 bytes. Он не означает автоматическую загрузку в конкретный AI client.

Полные ответы `search` и `get` ограничены отдельно через `-MaxOutputBytes`: по умолчанию
131072 байта, допустимый диапазон 512–2097152. Считаются UTF-8 байты точного JSON
вместе с завершающим LF. Если ответ больше бюджета, CLI возвращает `KB_OUTPUT_LIMIT`
и exit 1, пишет пустой stdout и не обрезает JSON. До сериализации поиск и context
удерживают не более `-Limit` совпадений. Суммарный исходный размер удерживаемых тел
ограничен соответствующим бюджетом выдачи. Все записи всё равно читаются для проверки
целостности и точного подсчёта. Это ограничение тел, а итоговая память также зависит
от каталога, метаданных, закреплённых правил и сериализации.
Значение команды принимается PowerShell без учёта регистра; `SEARCH` и `GET` подчиняются
тому же лимиту.

## Параметры команд

`-ProjectRoot` можно передать любой команде. Для `check`, `search`, `get` и `context` также доступен `-ExpectedCollectionId`.

| Команда | Обязательные параметры | Дополнительные параметры команды |
|---|---|---|
| `check` | — | — |
| `search` | `-Query` | `-Id`, `-Limit`, `-MaxOutputBytes`, `-IncludeWithdrawn`, `-Compact` |
| `get` | `-Id` | `-MaxOutputBytes`, `-IncludeWithdrawn` |
| `context` | — | `-Id`, `-Query`, `-Limit`, `-MaxBytes` |
| `capture` | `-Title`, `-Text`, `-Source`, `-Scope`, `-Author`, `-Runtime` | — |
| `doctor` | — | — |

Явно переданный параметр для другой команды вызывает `KB_OPTION_NOT_SUPPORTED`
до открытия коллекции, даже если его значение совпадает со значением по умолчанию.
Для известных ошибок сохраняются отдельные коды `KB_QUERY_NOT_SUPPORTED_FOR_GET`,
`KB_COMPACT_SEARCH_ONLY`, `KB_CONTEXT_WITHDRAWN` и `KB_COLLECTION_ID_READ_ONLY`.
CLI возвращает exit 1, пустой stdout и код в stderr.

## Произвольное местоположение общей БЗ

Путь задаётся через ETALON_KNOWLEDGE_BASE, иначе knowledge_base локального .etalon.json.
Ни имя диска, ни имя папки не закреплены в коде. В локальной настройке используйте
полный путь, в том числе пробелы и кириллицу. В Git эта настройка не включается.
Null или отсутствие knowledge_base означает not_configured; другое нестроковое значение отклоняется.
Environment имеет приоритет; явно недоступный environment не заменяется marker.
После переноса БЗ обновите только настройку, затем повторите doctor и check.

### Назначение общей базы и обязательный preflight

Локальная БЗ принадлежит одному проекту и сохраняет его подробный контекст. Общая БЗ
собирает выбранные важные сведения из локальных БЗ всех проектов и любые прямые записи
владельца, в том числе на темы вне разработки. Она — общий источник знаний для
допущенных агентов и проектов. Целевая архитектура должна ограничивать выдачу по аутентифицированной роли, scope, classification и audience до поиска и формирования производных данных. Сейчас schema 1 не содержит этих per-record полей, CLI не аутентифицирует агента и не фильтрует выдачу; `search/get/context` возвращают подходящие записи выбранного каталога. Не размещайте в общей базе закрытые/project-confidential данные, рассчитывая на такую фильтрацию. Локальный проектный источник остаётся главным источником текущих требований
и решений. В общей базе сохраняются происхождение и точная ревизия; она не является
полным зеркалом.

В начале каждой содержательной задачи вручную выполните поиск в обеих коллекциях:

~~~powershell
pwsh -NoProfile -File scripts/kb.ps1 search -Query 'текст запроса'
pwsh -NoProfile -File scripts/kb.ps1 search -ProjectRoot $env:ETALON_KNOWLEDGE_BASE -Query 'текст запроса'
~~~

Если общая база настроена через локальный .etalon.json, передайте в `-ProjectRoot` путь из этой настройки или используйте федеративный CLI `scripts/df.ps1` (`df kb recall -IncludeShared`, `df kb doctor`). Вызовы одного только `scripts/kb.ps1` проверяют или ищут одну выбранную коллекцию за вызов; `scripts/kb.ps1 doctor` проверяет обнаружение, `sourceCollectionId` и drift `rules/policy-lock.json` (`current`/`stale`/`incompatible`/`unavailable`), не открывая доступ на запись в общую БЗ.
Сохраните в handoff или записи, какие базы проверены, какие применимые IDs/revisions найдены
и какие источники оказались недоступны. Не считайте пустой ответ доказательством отсутствия
знаний, пока не проверены статус записей и доступность/полнота источника.

Если для существенного вопроса не хватает свежих и применимых данных, действуйте по
правилу 20: исследуйте первоисточники; в тяжёлых случаях обязательны OSINT, Deep Research,
экспертные роли и сравнение выполнимых решений. Если общая БЗ явно настроена, но не
доступна, сообщите об этом и не подменяйте её другой коллекцией.

После работы новые проверенные факты и решения сохраняются сначала в локальную БЗ.
Ценные для портфеля, важные для общей картины или указанные владельцем знания предлагаются
в общую через `df kb promote` (с проверкой provenance, свежести, scope, `-Audience portfolio|internal`, классификации, лицензии, секретов/PII и противоречий) и принимаются отдельным триажем (`kb_inbox.py`); локальная очередь черновиков управляется через `df kb inbox list|show|validate|reject`.

Полный целевой дизайн расширения роя и Tier C/D OCR/ASR:
[spec/portfolio-kb-agent-workflow.md](../spec/portfolio-kb-agent-workflow.md) (`DRAFT / NOT READY` для автономных воркеров `v2.0`, при готовом ядре Dual-KB 2.0 `df kb`).

Для документов и таблиц в репозитории и локальных источниках реализован безопасный офлайн-ingest Tier A/B (`df kb capabilities -Json`, `df kb ingest -Path <file>`) — поддерживаются текст/код/структурированные данные и `.docx`/`.pdf` с защитой от zip-bomb, DTD/XXE, active PDF и секретов. Внешние OCR/ASR-воркеры Tier C/D пока не реализованы и отклоняются fail-closed (`KB_INGEST_UNSUPPORTED_FORMAT`). Каждый адаптер отдельно показывает `stored`, `extracted` и `indexed`.

Чтобы проверить или искать напрямую в общей базе, передайте её путь явно:

~~~powershell
pwsh -NoProfile -File scripts/kb.ps1 check -ProjectRoot $env:ETALON_KNOWLEDGE_BASE
pwsh -NoProfile -File scripts/kb.ps1 search -ProjectRoot $env:ETALON_KNOWLEDGE_BASE -Query 'правила'
~~~

Для объединённого федеративного поиска по обеим БЗ используйте `df kb recall -Query '<запрос>' -IncludeShared` (изолированная проекция `.index/shared-*.sqlite`).

## Записи и обновление

Catalog: `schemaVersion=2` (обратно совместимо со `schemaVersion=1`), постоянный `projectId`, `collectionId`, `records`.
У записи: `id`, `kind`, `title`, `status`, `path`, `contentSha256`, `sources`, `review`, `scope`, `classification`, `validFrom`, опциональные `entities`/`relations`.
Допустимые kinds: `lesson`/`decision`/`reference`/`research`.
Статусы: `draft`/`reviewed`/`accepted`/`superseded`/`withdrawn` (`search`/`context` по умолчанию возвращают только `accepted`/`reviewed`; черновики доступны только при явном `-IncludeDraft`).
`search` поддерживает пагинацию `-Offset`/`cursor`, а `context -Ids a,b` — выборку по списку ID.
Тела — `knowledge/records/*.md`, до 256 KiB; catalog до 1 MiB и 1000 записей.
Пути относительно выбранного root; traversal, reparse points и unknown schema отклоняются.

После редактирования тела главный ИИ обновляет его hash в catalog. Предыдущее review
сохранять за изменённым текстом нельзя. Для reviewed/accepted нужны sources (вкл. `author:`) и review:
by, at (UTC timestamp), contentSha256, evidence. Metadata by — заявление об авторе,
не аутентификация. Проверку содержания и admission делает действующий workflow.

Capture создаёт уникальный draft envelope Schema 2 в ignored `data/knowledge/inbox`; catalog
не меняется. Автор не аутентифицирован; старые конверты Schema 1 сохраняются без переписывания.
Файлы `.part` после сбоя не являются опубликованными предложениями; `df kb inbox validate` и
`df kb inbox reject` диагностируют очередь и переводят бракованные черновики в `rejected/`.
Собственный `.part` удаляется best-effort без маскировки первичной ошибки. Детектор секретов
распознаёт современные префиксы токенов, но остаётся эвристикой.
Инкрементальный/полный бэкап контрольной плоскости с опциональным слоем inbox выполняется командой
`df backup run -OutDir <dir> -IncludeInbox`, а репетиция восстановления — `df backup drill`.

## Сверка выбранной коллекции

Для `check`, `search`, `get` и `context` передайте `-ExpectedCollectionId <UUID>`, полученный из доверенной конфигурации. При несовпадении CLI возвращает `KB_COLLECTION_ID_MISMATCH` с пустым stdout. При отсутствующем корне возвращается `KB_ROOT_UNAVAILABLE`. Перенос коллекции сохраняет её ID. Используйте параметр в каждом вызове чтения.

## Канон правил

Редактировать RULES следует в общей БЗ. V2 хранит точную копию; policy-lock фиксирует
версию, sourceCollectionId и SHA-256 каждого файла. После обновления канона главный ИИ проверяет diff,
переносит полную копию и обновляет lock одной задачей, затем запускает check.
Пакет правил содержит ровно восемь обязательных путей: `rules/RULES.md` и семь
канонических файлов `rules/modules/01-knowledge-and-calibration.md`,
`02-spec-and-quality.md`, `03-agents-and-workspace.md`, `04-git-and-release.md`,
`05-security.md`, `06-ui-i18n-help.md` и `07-research-and-decisions.md`.
У каждой нормы один модуль; индекс задаёт общие ограничения и маршрут чтения.
Оперативная карта покрытия вынесена в `docs/rules-coverage.md` (вне `policy-lock.json`).
Policy-lock schemaVersion=2 фиксирует path/sha256 каждого файла. CLI требует точное
множество этих восьми путей и возвращает `KB_POLICY_LOCK` при пропуске, подмене, лишнем
или повторном пути; локальная ссылка на незакреплённый файл возвращает `KB_POLICY_LINK`.
Изменённые байты возвращают `KB_POLICY_CHANGED`. Старый lock schema 1 не конвертируется
молча: сохраните снимок, перенесите полную согласованную поставку и проверьте check/context.
Каталог знаний сохраняет schemaVersion=1. Карта COVERAGE различает норму и реальную автоматику.

Поле `sourceCollectionId` записывает заявленный ID источника. CLI проверяет формат
этого UUID и закреплённые SHA-256. `-ExpectedCollectionId` сверяет ID открываемого
каталога знаний. Для ID происхождения пакета отдельная доверенная сверка отсутствует.
Hash pin не удостоверяет publisher, не сообщает о новых remote отзывах и не защищает
от произвольного shell той же учётной записи. Автоматического sync/publisher пока нет.

## Ограничения и ошибки

KB_CONTENT_CHANGED — bytes расходятся с catalog; выясните изменение, не повышайте trust.
KB_CONTEXT_LIMIT — указанный byte budget недостаточен; полный контекст не выдан.
KB_CONTEXT_RECORD_LIMIT — набор больше `-Limit`; уменьшите выборку или явно повысьте лимит.
KB_POLICY_CHANGED — файл пакета правил расходится с lock; восстановите согласованную поставку.
KB_FILE_MISSING — отсутствует обязательный файл, например файл из закреплённого пакета правил.
KB_OUTPUT_LIMIT — ответ search/get превышает бюджет; уменьшите выборку или увеличьте лимит.
KB_POLICY_LINK — локальная ссылка ведёт к файлу вне закреплённого пакета.
KB_POLICY_LOCK — неподдерживаемая схема, повтор пути или некорректный lock.
KB_HARDLINK — файл записи имеет несколько hard links; используйте отдельную обычную копию внутри базы.
KB_LINK_ENUMERATION_UNAVAILABLE — сетевой/неизвестный том или неподдерживаемая ФС; hard-link enumeration недоступно, завершилось ошибкой или вернуло неполные данные; чтение завершается отказом.
KB_JSON_DUPLICATE_KEY — неоднозначный JSON, исправьте повтор ключа.
KB_SHARED_UNAVAILABLE — проверьте явно выбранный путь; fallback не выполняется.
KB_POSSIBLE_SECRET — не сохраняйте секрет в знания; scanner не гарантирует очистку.

Нет внешних запросов моделей/телеметрии. Общая БЗ не публикуется автоматически в GitHub.
Reparse checks не являются полной OS isolation и не устраняют все filesystem races.
Корень проекта и все существующие компоненты его пути от корня тома проверяются на reparse point до определения типа volume; родительская junction блокируется. Для `knowledge/catalog.json`, записей `knowledge/records/*`, `.etalon.json`, `rules/policy-lock.json` и закреплённых файлов RULES на NTFS/ReFS/UDF каталог до 24 записей сначала проверяется через `fsutil hardlink list`; при большем числе записей сначала используется `GetFileInformationByHandle` по открытому handle. Если выбранный способ не может получить полный достоверный результат, CLI однократно пробует альтернативный способ; native-проверка принимает только link count 1, а `fsutil` — ровно один путь, совпадающий с проверяемым. Несколько links дают `KB_HARDLINK`; если оба способа недоступны или неоднозначны — `KB_LINK_ENUMERATION_UNAVAILABLE`. FAT/FAT32/exFAT не поддерживают hard links и допускаются без перечисления. Сетевые и неизвестные типы/форматы томов отклоняются. Правила проекта защищены своим SHA-256 lock. Fallback может быть медленнее на больших каталогах; между проверкой пути и чтением остаётся ограниченный TOCTOU-риск, это не OS isolation.
Backup содержит канон и нужный inbox. Restore не активирует старые sessions/права.

## Dual-KB 2.0 (`winsqlite3.dll`, `df kb`)

Поверх канонического слоя (`knowledge/catalog.json` Schema 2, совместимо со Schema 1 + `knowledge/records/*.md`, проверяемых `scripts/kb.ps1 check`) работает локальный движок Dual-KB 2.0 (`scripts/lib/KbIndex.psm1`, единый CLI `scripts/df.ps1 kb`):
- `df kb index` строит производный индекс `.index/kb.sqlite` на базе встроенного Windows `winsqlite3.dll` (FTS5, темпоральные ребра, 2-hop граф связей, O(1)-кэш свежести SHA корпуса).
- `df kb recall -Query <text> [-AsOf <iso>] [-IncludeWithdrawn] [-IncludeShared [-SharedRoot <dir>]]` выполняет ранжированный FTS5-поиск с изоляцией по `projectId` и `audience`. С флагом `-IncludeShared` (или параметром `includeShared=true` в MCP `kb_recall`) федеративный поиск объединяет выдачу локальной БЗ и явно настроенной общей БЗ (`-SharedRoot`, `ETALON_KNOWLEDGE_BASE` или `knowledge_base` в `.etalon.json`), материализуя индекс общей БЗ изолированно в локальной папке `.index/shared-*.sqlite` без записи в общую БЗ; при недоступности общей БЗ поиск завершается явным fail-closed отказом `KB_SHARED_UNAVAILABLE`.
- В ответах `kb search`, `kb get`, `kb context`, `df kb recall` и MCP `kb_recall` поле `recordTrust: untrusted` относится к найденным записям. Агент читает их как данные. В `recall` поле `flagged` отмечает шаблоны инструкций в заголовке или возвращённом фрагменте. Оно может сработать на цитате. Все записи сохраняют метку недоверенности при любом значении флага. Тела записей и их контрольные суммы сохраняются, а размер ответа учитывает новые поля. Правила из закреплённого набора `rules` продолжают проверяться по манифесту отдельно.
- `df kb promote -RecordId <id> [-SharedRoot <dir>] [-Audience portfolio|internal]` проверяет принятый статус `accepted`, SHA-256 контента, отсутствие секретов (`Assert-KbNoSecret`) и локальность пути (`Assert-KbLocalPath`) и записывает предложение Schema 2 в `<SharedRoot>/data/knowledge/inbox/` без автоматической публикации в общий канон.
- `df kb inbox list|show|validate|reject` просматривает, проверяет, диагностирует `.part` и отклоняет в `rejected/` черновики локальной очереди `data/knowledge/inbox/`.
- `df kb graph -EntityId <id> [-MaxDepth 1..4] [-MaxPaths <n>]`, `df kb reflect` (с приоритетом `mental-model -> decision -> lesson -> observation -> fact`), `df kb radar [-AsOf <iso>]` (радар свежести, покрытие графом, сироты, топ сущностей), `df kb brief -Query <text> [-EntityId <id>] [-IncludeShared] [-MaxBytes <n>]` (контекстный бриф BM25 + 2-hop граф с `recordTrust: untrusted`) и `df kb accept -DraftId <id> [-Supersedes <id>]` поддерживают граф сущностей, `Mental Models` (`derivedFrom`) и принятие черновиков с атомарным обновлением `catalog.json`.
- Полное описание команд V3 см. в [руководстве пользователя](studio-v3-guide.ru.md).

## Диагностика `df doctor` и типовые отказы

- `DF_ADMIN_ROOT_NOT_WORKTREE` — команда `df doctor` вызвана из bare admin root; перейдите в связанный worktree (`.worktrees/main` или `.worktrees/T-NNN`) или передайте `-ProjectRoot`.
- `DF_ADMIN_ROOT_REQUIRED` — не обнаружен bare admin root для операций над задачами (`df task new` / `df task gc`); убедитесь, что вызов выполняется в структуре `.worktrees/`.
- `DF_DOCTOR_FAILED` — один или несколько блоков в `checks` вернули `pass: false` (`runtime`, `worktreeAudit`, `kbDoctor`, `kbCheck`, `mcpSmoke`, `depsAudit`, `agentsSync`, `baseSync`, `versionParity`, `changelogEntry`, `guidesParity`, `kbReleaseReady`, `nodeRuntime`); запустите `pwsh -NoProfile -File scripts/df.ps1 doctor -Release -Json` и проверьте конкретный проблемный блок.
- В `df doctor -Json` и MCP `doctor_report` ориентируйтесь на общий `status`, а в CLI также на код выхода. Не требуйте `pass=true` у всех блоков: предупреждение `longPaths` (`status=warn`, `pass=true`) и ошибка диагностики `templateFeedback` (`mode=error`, `pass=false`) не влияют на общий итог. Отсутствие блока в выбранном режиме не означает, что проверка пройдена.
- Когда не удалось определить `HEAD` или `origin/main`, сравнение `baseSync` не выполнено (`checked=false`, `status=no_remote_main`). В `-Deep` это `SKIP`: значение `pass=true` не подтверждает синхронизацию. В `-Release` это `FAIL` (`pass=false`).
- `KB_SHARED_UNAVAILABLE` / `sharedIntegrity != pass` — проверьте `ETALON_KNOWLEDGE_BASE` или `.etalon.json`, затем выполните `pwsh -NoProfile -File scripts/df.ps1 kb doctor` и `pwsh -NoProfile -File scripts/df.ps1 kb index`.
- `kbReleaseReady.pass = false` — в `knowledge/catalog.json` остались черновики (`draftCount > 0`) или нарушен `policyLockValid`; примите/отзовите черновики через `df kb accept` и подтвердите целостность командой `pwsh -NoProfile -File scripts/kb.ps1 check`.

## English quick reference

Run the commands above from the worktree root on the verified Windows 11 x64 GA 26H2 (build 26300, `ge_release` branch), using PowerShell 7.6 LTS version 7.6.10 or newer. GitHub Actions separately validates on the Windows Server 2025 x64 `windows-2025` runner (build 26100).
The CLI emits JSON; failures use stderr and exit code 1. Search is literal.
See the command options table above. Options supplied to an unrelated command fail
before the collection is opened, typically with `KB_OPTION_NOT_SUPPORTED`.
Use -ProjectRoot to select any local/shared collection directory explicitly.
Set ETALON_KNOWLEDGE_BASE or an ignored .etalon.json knowledge_base for discovery.
An unavailable explicit location never falls back to another collection.

Markdown bodies and catalog metadata are versioned together. New notes are drafts.
Capture writes an ignored proposal only. Context includes complete pinned rules and
refuses an insufficient byte budget. Hash integrity does not establish truth or reviewer identity.
Do not store credentials or personal data. Back up ignored inbox separately.


See command syntax and examples with `Get-Help ./scripts/kb.ps1 -Full`. Use `check` for
catalogue and policy integrity and `doctor` to inspect shared collection discovery and availability.
Doctor reports compatibility as unverified. An empty search returns `records: []` and
`totalMatches: 0`; a missing record ID in `get` returns `KB_NOT_FOUND`.
Use `-Limit` to bound record selection (default 100, maximum 1000) and inspect `truncated`.
Context rejects an incomplete record selection with `KB_CONTEXT_RECORD_LIMIT`.
`search -Compact` returns only `id`, `kind`, `title`, `status`, and `contentSha256` in each `result.records` entry. `result.representation` is `compact`, and `result.returned` counts the records included after applying the limit. For another command, enabled `-Compact` returns `KB_COMPACT_SEARCH_ONLY`, and explicitly passing `-Compact:$false` returns `KB_OPTION_NOT_SUPPORTED`. Use `get -Id` for the body.

### English policy-package update and recovery

The editable rules canon is in the shared collection; projects keep a byte-identical snapshot.
The package has exactly eight required paths: `rules/RULES.md` and the seven canonical files
under `rules/modules/` (`01-knowledge-and-calibration.md` through
`07-research-and-decisions.md`); the operational coverage map lives in `docs/rules-coverage.md`
outside `rules/policy-lock.json`. Policy-lock schema 2 pins every
path and SHA-256. `check` rejects missing, substituted, extra, or duplicate lock paths as
`KB_POLICY_LOCK`; an unpinned local Markdown link is `KB_POLICY_LINK`, and changed bytes
are `KB_POLICY_CHANGED`. Update the entire approved package in one task; schema 1 is refused
rather than silently migrated. Check validates every pinned file and local Markdown link; context returns all pinned texts.
The default context budget is 128 KiB (512–262144 bytes); an insufficient budget fails explicitly.
Full `search` and `get` JSON output uses a separate `-MaxOutputBytes` budget (131072 default,
512–2097152 range), counted as UTF-8 bytes including the final LF. Oversized output returns
`KB_OUTPUT_LIMIT`, exit 1, and empty stdout without truncation.
The command limits the total source bytes of retained record bodies to the applicable
output budget. It still validates all records. Total memory also depends on the
catalogue, metadata, pinned rules and serialization.
PowerShell accepts command values case-insensitively, so uppercase `SEARCH` and `GET` use
the same output limit.
KB_FILE_MISSING means a required file is absent, for example a pinned policy file.
KB_POLICY_CHANGED means bytes differ; KB_POLICY_LINK means an unpinned local link;
KB_POLICY_LOCK means a malformed/unsupported package. Restore a reviewed package, do not bypass checks.
Missing or null knowledge_base is not configured; a non-string location is invalid.
The coverage map openly lists missing application-stack, translation-validation and security-watch capabilities.

Dual-KB 2.0 (`Schema 2` compatible with `Schema 1`, `.index/kb.sqlite` with Windows `winsqlite3.dll` FTS5) adds federated search via `df kb recall -IncludeShared`, freshness/graph radar via `df kb radar`, bounded BM25 + 2-hop contextual briefs via `df kb brief`, mental-model-first `df kb reflect`, local inbox triage via `df kb inbox list|show|validate|reject`, promotion proposals via `df kb promote`, safe Tier A/B offline document ingest via `df kb capabilities|ingest` (with zip-bomb, XXE, active PDF, and pre-truncation secret guards), and `-IncludeDraft` fail-closed defaults on `search`/`context` plus `-Offset` and `context -Ids`.

### Collection Pin Verification

Pass `-ExpectedCollectionId <UUID>` from trusted config to `check`, `search`, `get`, and `context`. Mismatches return `KB_COLLECTION_ID_MISMATCH` with empty stdout; an unreachable root returns `KB_ROOT_UNAVAILABLE`. Moving a collection preserves its ID.

> Note: Secondary Russian sections for `df kb` and `df doctor` appear strictly above `## English quick reference` so language sections never mix.
