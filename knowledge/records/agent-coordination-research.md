# Исследование: память агентов и операционная координация

- **Проект:** Development Folder V2
- **Автор:** OpenAI Codex (GPT-6); read-only GitHub research и статический просмотр выбранных docs/source/tests; §§5–7 — pinned review GitHub-аналогов; §7 дополнен внутренними ролевыми Codex-проходами и целевым backup/restore pass; §8 — credential authority pass, это не внешнее межпроизводительское ревью
- **Дата:** 2026-11-16
- **Версия материала:** v1.6.0
- **Тип:** research
- **Статус:** draft — идеи для обсуждения; не утверждённые требования, архитектура или выбор продукта
- **Связь:** T-009; дополняет agent-workflow-research.md и progress-and-eta-research.md

## Область и метод

**Вопрос:** как связать вторую память, рабочее состояние нескольких агентов, назначения, передачи, проверки и общую доску, сохраняя локальный режим и контроль владельца.

Проведены четыре целевых GitHub-запроса о local-first multi-agent memory, provenance/admission, durable task coordination и desktop/workspace orchestration. Четыре проекта закреплены по текущим main SHA и деревьям; три новых проекта проверены по README, выбранным документам, исходникам и/или тестам. Для Open Multi-Agent просмотрены документы и тесты, но не реализация store целиком. Ранее исследованный MemoryLedger найден снова поиском и не считается новым source-level review этого прохода.

Это исследовательский синтез. Поиск не предоставил количества результатов, пагинации или статуса неполного ответа, поэтому он не исчерпывающий. Upstream-код не скачивался целиком, не запускался и не копировался в проект.

## 1. Источники и проверенные механизмы

### Open Multi-Agent — точность контекста и durable approvals

[Shared memory и передачa результата по зависимостям](https://github.com/open-multi-agent/open-multi-agent/blob/a1744e3b12692a52c21da27c6e3d1e0552a74e5e/docs/shared-memory.md#L234-L241), [durable approval lifecycle](https://github.com/open-multi-agent/open-multi-agent/blob/a1744e3b12692a52c21da27c6e3d1e0552a74e5e/docs/durable-approvals.md#L169-L179), [проверка восстановленного запроса и ограничения CAS/store](https://github.com/open-multi-agent/open-multi-agent/blob/a1744e3b12692a52c21da27c6e3d1e0552a74e5e/docs/durable-approvals.md#L232-L265), [тесты namespacing, redaction и expiry](https://github.com/open-multi-agent/open-multi-agent/blob/a1744e3b12692a52c21da27c6e3d1e0552a74e5e/packages/core/tests/shared-memory.test.ts#L29-L86) и [неразрушающего чтения истёкшей памяти](https://github.com/open-multi-agent/open-multi-agent/blob/a1744e3b12692a52c21da27c6e3d1e0552a74e5e/packages/core/tests/shared-memory.test.ts#L2043-L2070). Проверены main commit a1744e3b12692a52c21da27c6e3d1e0552a74e5e, tree bf1fc100bad31291bfeb4037b013358b6bf9002b, repository ID 1197656406. Корневой LICENSE — MIT.

Подтверждённая идея: результат завершённой задачи записывается в namespace агента и автоматически передаётся задачам-зависимостям. По умолчанию следующая задача получает только прямые зависимости; весь общий summary открывается явной настройкой. Payload может быть raw или структурированным, имеет ограничение размера, а некорректное structured-представление приводит к отказу задачи, а не к пустому контексту. Тесты проверяют разделение namespace, masking/redaction при записи и фильтрацию expiry без удаления источника на чтении.

Durable approval сохраняет точный reviewed request отдельно от telemetry, повторно валидирует ввод при восстановлении и отказывает при изменившемся содержимом или неподходящем хранилище. Это хорошая дисциплина связывания «что именно одобрено» с «что именно будет исполнено».

Ограничения важны: FileStore даёт CAS только нескольким callers одного экземпляра и не обеспечивает межпроцессную блокировку. CAS решения не закрепляет единственного владельца resume. Встроенных UI, reviewer transport, reviewer identity/authentication и audit-процесса показа нет; их обязан создать интегратор. Трасса и квитанция — производные данные, авторитетом остаётся primary approval row. Это библиотечная часть, не готовая общая доска.

### taskgraph — долговечный локальный граф задач

[Состояния, таблицы и локальная SQLite-модель](https://github.com/BudEcosystem/taskgraph/blob/679ae68d92afb6a7b8503762f656dd89b0d6483e/README.md#L176-L207), [claim/start/heartbeat/progress](https://github.com/BudEcosystem/taskgraph/blob/679ae68d92afb6a7b8503762f656dd89b0d6483e/README.md#L277-L293), [durable sleep/wake](https://github.com/BudEcosystem/taskgraph/blob/679ae68d92afb6a7b8503762f656dd89b0d6483e/README.md#L294-L316), [events, MCP и SSE](https://github.com/BudEcosystem/taskgraph/blob/679ae68d92afb6a7b8503762f656dd89b0d6483e/README.md#L510-L535), [конкурентный claim test](https://github.com/BudEcosystem/taskgraph/blob/679ae68d92afb6a7b8503762f656dd89b0d6483e/src/db/tests.rs#L77-L136), [idempotent wake/reclaim regression](https://github.com/BudEcosystem/taskgraph/blob/679ae68d92afb6a7b8503762f656dd89b0d6483e/src/db/tests.rs#L973-L1024). Проверены main commit 679ae68d92afb6a7b8503762f656dd89b0d6483e, tree f9f2d4d3daae9ecf2b46cd0dd125e5694ce515c8, repository ID 1173242603. Корневой LICENSE — Apache-2.0.

В выбранной ревизии README описывает SQLite-проект, задачи, зависимости, artifacts, notes, затронутые файлы, process observation state, retryable outbox и event log. Claim-ready-work заявлен атомарным; тест claim_task_concurrency_single_winner проверяет единственного победителя. Результат и заметки становятся контекстом downstream-задач. Sleep сохраняет идентификатор логического агента и opaque state reference, очищает heartbeat, задаёт wake time; раннее или устаревшее возобновление отклоняется. Тест проверяет, что wake event не дублируется, а sleeping-задача не отбирается по истечении heartbeat.

Для нашей доски интересны понятные статусы, DAG, ownership/heartbeat, durable pause/wake и наблюдаемый журнал событий. MCP и SSE — интерфейсы к одному состоянию, не отдельные источники истины.

Ограничения: README прямо ориентирует проект на небольшие и средние workloads, а не тысячи распределённых workers или строгие cross-region workflow guarantees. HTTP/SSE сервер, callbacks, subprocess observation и MCP увеличивают поверхность безопасности; этот проход не является аудитом auth, bind address, ACL, sandbox, dependency health, Windows install или аварийного восстановления. Наличие SQLite не означает, что файл БД можно безопасно разместить на сетевом диске или совместно открыть с нескольких ПК.

### Exocortex — provenance и границы доверия

[Позиционирование, память, tool policy, worktree и threat boundary](https://github.com/xD4O/exocortex/blob/e762971405073ec8489f0777a423e941e6e6e8c9/README.md#L171-L182), [поиск кандидатов на повышение confidence](https://github.com/xD4O/exocortex/blob/e762971405073ec8489f0777a423e941e6e6e8c9/src/exocortex/memory/promotion.py#L41-L84), [применение и audit event](https://github.com/xD4O/exocortex/blob/e762971405073ec8489f0777a423e941e6e6e8c9/src/exocortex/memory/promotion.py#L87-L122), [тесты разных и повторных источников](https://github.com/xD4O/exocortex/blob/e762971405073ec8489f0777a423e941e6e6e8c9/tests/unit/test_promotion.py#L53-L162). Проверены main commit e762971405073ec8489f0777a423e941e6e6e8c9, tree 412c40dc90d94f8f0a33ef87bdbeb187438df805, repository ID 1221935722. Корневой LICENSE — MIT.

README заявляет SQLite-backed shared memory с provenance на записях, policy middleware перед tool execution, operator approval для рискованных инструментов, отдельный git worktree на задачу и append-only replayable audit log. В выбранном коде confidence promotion ищет похожие записи и считает различные source-строки; тесты проверяют порог разных источников и то, что повтор одного источника не считается множественным подтверждением. Изменение уровня сопровождается audit event.

Это полезные идеи для provenance, изоляции рабочего дерева и явной лестницы доверия. Однако автоматическое повышение confidence не доказывает истинность записи: независимость agent identity и отсутствие сговора не устанавливаются одним числом source IDs. README прямо ограничивает threat model доверенным локальным оператором и не пытается защищать от злонамеренного агента или hostile multi-tenant среды. Поэтому consensus между агентами не должен автоматически делать утверждение каноническим или разрешать внешнее действие.

## 2. Синтез под требования владельца

Следующие пункты — концептуальная целевая модель для будущего ТЗ, не утверждённая схема или выбор технологий.

1. **Разделить три вида состояния.** Каноническая БЗ хранит допущенные решения/уроки с происхождением и версией; operational ledger хранит task/run/message/approval events; приватный рабочий контекст агента содержит временные заметки и черновики. Их нельзя сваливать в одну «общую память» без namespace и правил допуска.
2. **Давать контекст по необходимости.** По умолчанию агент получает ТЗ/карточку, явно разрешённые файлы и результаты прямых зависимостей. Полный проектный/общий memory summary — только по разрешённому scope. Каждая запись несёт источник, владельца/agent ID, проект и задачу, время, confidence/status, ACL и правила expiry/retention. Внешний текст остаётся недоверенными данными, пока не пройдёт admission.
3. **Сделать журнал первичным, доску — представлением.** Назначение, claim, heartbeat, вопрос, ответ, handoff, artifact, блокировка, approval и closeout — типизированные события с устойчивыми IDs, actor, timestamp и correlation/task ID. Доска, chat timeline и dashboard строятся как проекции; восстановление пересобирает проекции из проверяемого состояния.
4. **Не допускать двойное выполнение.** Claim должен быть атомарным и ограниченным проектом/задачей, с owner, lease/expiry, heartbeat, fencing/version и явным восстановлением просроченной работы. Повторные callbacks/event delivery должны иметь idempotency key. Sleeping/paused/review/blocked не следует считать ready.
5. **Оформлять передачу как durable handoff.** Передавать структурированный output, ссылки на artifacts, изменённые пути, evidence, известные ограничения, открытые вопросы и следующий шаг. Task graph владеет retries, dependency readiness и wake; адаптер агента владеет provider-specific conversation/checkpoint. Opaque ref отделяет данные orchestration от больших provider state.
6. **Одобрение привязывать к содержимому и исполнителю.** Approval request immutable; включать exact payload/hash, область действия, кто и что проверил, reviewer identity и expiry/revocation policy. Перед выполнением повторно валидировать payload и конфигурацию. UI-галочка или лог-сообщение не являются gate; отсутствие durable approval store, reviewer identity или актуального hash должно отказывать.
7. **Память повышать постепенно.** Наблюдение → предложенная запись → provenance/дедуп → проверка правил и конфликтов → человеческое принятие для канонической БЗ. Согласие нескольких моделей можно показывать как supporting signals, а не как доказательство факта. Исходный event остаётся доступным по retention policy.
8. **Оставить local-first переносимым.** Владелец задаёт data root при установке/doctor; внутренние ссылки используют IDs и относительные пути внутри проверенного root. Перенос между дисками/ПК — отдельный export/import/sync protocol с manifest, hashes, conflict handling, backup/restore и проверкой места/прав. Не считать общий SQLite-файл безопасным межсетевым транспортом.
9. **Контролировать egress.** По умолчанию не отправлять модели чужие логи, prompts, полный chat history, исходники и сведения о других проектах. Каждый внешний context bundle ограничен task scope и классификацией данных; передача имеет объяснимый preview, источник, provider и журнал разрешения владельца.

### Идеи для дальнейшей проработки

| Направление | Что взять как ориентир | Что обязательно перепроектировать |
|---|---|---|
| Контекст между задачами | OMA: dependency-only по умолчанию, полный общий контекст только opt-in | ACL/namespace на нашей модели проектов и агентов; размер и классификация контекста |
| Операционная доска | taskgraph: DAG, atomic claim, heartbeat, durable sleep/wake, события и artifacts | транспорт/ACL, multi-PC sync, Windows/portable data root, модель восстановления |
| Доверие к памяти | Exocortex: provenance, аудит, worktree isolation, отдельные этапы confidence | threat model: злонамеренный/ошибающийся агент, owner approval для canonical memory, проверяемая identity и правила против consensus-as-truth |

## 3. Не переносить как есть

- Привязку к конкретному TypeScript, Rust, Python, SQLite, MCP, HTTP или web UI: это кандидаты/примеры, не выбранный стек.
- Открытие всей памяти каждому следующему агенту.
- Автоматическое принятие знаний или повышение «истинности» только на основании совпадения ответов агентов.
- Approval без отдельного авторизованного reviewer, durable primary record и повторной проверки exact content.
- Предположение, что локальный файл-БД автоматически является безопасным multi-PC sync backend.
- Запуск upstream install scripts, зависимостей, агентов или инструментов в нашей среде.

## 4. Ограничения и пределы доказательств

Четыре целевых GitHub-запроса; четыре репозитория получили pinned commit/tree/repository ID, три новых источника рассмотрены по выбранным docs/source/tests. Поиск не exhaustive. Данные о количестве результатов недоступны. GitHub REST API metadata endpoints не удалось прочитать через search tool; HEAD проверялся через git ls-remote, tree — через filtered metadata fetch без blob objects, repository ID — по публичным метаданным GitHub. Root LICENSE прочитан по pinned revisions.

Не проводились upstream build/test runs, полные license/issue/release/advisory/dependency audits, threat-model verification, Windows end-to-end и multi-PC recovery tests. Описанные в репозиториях тесты не запускались, их реальные CI результаты в этом проходе не проверялись. GitHub README statements отдельно помечены как утверждения авторов, не как проверенные гарантии продукта.

Ни один продукт, библиотека, язык, база, протокол или архитектура не выбраны. Код, тексты и схемы не копировались. ТЗ остаётся DRAFT/NOT READY; для реализации требуется отдельное ТЗ с критериями и испытаниями по выбранным решениям владельца.

## 5. Дополнительный GitHub pass: память, coordination UI и восстановление (2026-11-16)

**Метод.** Текущие `HEAD → main` сверены read-only через `git ls-remote --symref`; выбранные README/исходники/тесты/CI просмотрены на этих SHA. Donor code/tests не запускались и не копировались.

### The Vault — близкий UX «память + рабочая доска»

[README](https://github.com/aliihsaad/the-vault/blob/6ec2485b83bb2062bc052b780b01701a4c711b8c/README.md), [typed collaboration model](https://github.com/aliihsaad/the-vault/blob/6ec2485b83bb2062bc052b780b01701a4c711b8c/packages/core/src/types/vault-collab.ts), [launch approval/actions](https://github.com/aliihsaad/the-vault/blob/6ec2485b83bb2062bc052b780b01701a4c711b8c/packages/core/src/services/vault-collab-actions.service.ts) просмотрены на `6ec2485b83bb2062bc052b780b01701a4c711b8c` (MIT). README описывает опциональный coordination extension со своей локальной SQLite БД, которую memory engine только читает; агенты получают свои inbox через receive loop. Модель содержит heartbeat/freshness, возможности сессии, claims/leases, зависимости handoff, события, обсуждения и launch requests. Выбранный action code требует approve и затем строит команду, а README заявляет видимое окно Windows worker и copyable fallback.

**Для нас:** доска и принятая долговременная БЗ должны иметь разные owner stores и lifecycle; агентский snapshot должен иметь время/heartbeat и состояние `stale/unknown`; запуск обязан иметь проверяемую авторизацию, preview команды и ручной fallback. README/source excerpt не доказывают полноценную Windows sandbox или безопасность процессов.

### Agent-Memory-OS (a2578348864a-sys) — лёгкий admission для локальной БЗ

[README](https://github.com/a2578348864a-sys/Agent-Memory-OS/blob/06ee0e599b4629ee9fc33b2325cea5e0153c1556/README.md), [Codex instructions](https://github.com/a2578348864a-sys/Agent-Memory-OS/blob/06ee0e599b4629ee9fc33b2325cea5e0153c1556/CODEX.md), [Windows CI definition](https://github.com/a2578348864a-sys/Agent-Memory-OS/blob/06ee0e599b4629ee9fc33b2325cea5e0153c1556/.github/workflows/windows-ci.yml) проверены на `06ee0e599b4629ee9fc33b2325cea5e0153c1556` (MIT). README показывает Markdown-карточки, фиксированный шаблон, draft→promotion, локальную write lease, snapshot backup с SHA-256 manifest и Windows CI. Сам автор прямо ограничивает lease собственным knowledge vault, не исходным репозиторием.

**Для нас:** адаптировать понятия проверяемого draft, receipt/manifest backup и область владения записью. Lease — кооперативная блокировка содержимого БЗ, не security boundary и не lock для task worktree. README заявляет Windows PowerShell 5.1+, несовместимый с нашей поддерживаемой политикой `pwsh` 7; workflow прочитан, CI-run и behavior не запускались.

### Praxia — постепенное продвижение знания

[Memory-cycle design](https://github.com/praxia-dev/praxia/blob/689925604a95ba959962cf65ad15a86166ded6ec/docs/memory-cycle.md) и [privacy policy](https://github.com/praxia-dev/praxia/blob/689925604a95ba959962cf65ad15a86166ded6ec/docs/legal/PRIVACY.md) просмотрены на `689925604a95ba959962cf65ad15a86166ded6ec` (Apache-2.0). Модель разделяет personal memory, candidate consolidation, общую память и review-управляемый Markdown-канон; описаны сигналы promotion: частота, outcome и LLM self-evaluation, а также opt-out. Privacy template указывает, что hosted LLM может получить prompt и retrieved context, и сам помечен незавершённым/не прошедшим counsel review.

**Для нас:** применима только граница private→candidate→shared/canonical с provenance и явной приёмкой. Автоматический score или совпадение агентов не должны сами изменять общую БЗ; внешняя передача остаётся запрещённой без явного разрешения.

### MIRA — переносимость и безопасное восстановление

[Backup guide](https://github.com/Vexillon-ai/MIRA/blob/f5b2db1f1f9453429cea45b045bec857716bfcc9/docs/guides/backup-and-restore.md), [admin backup/restore handler](https://github.com/Vexillon-ai/MIRA/blob/f5b2db1f1f9453429cea45b045bec857716bfcc9/src/server/handlers/backup.rs) и [crypto framing](https://github.com/Vexillon-ai/MIRA/blob/f5b2db1f1f9453429cea45b045bec857716bfcc9/src/install/backup_crypto.rs) просмотрены на `f5b2db1f1f9453429cea45b045bec857716bfcc9` (AGPL-3.0-or-later). Руководство описывает полный data-dir archive, включая мастер-ключи/provider API keys; код задаёт version-tagged формат, AES-256-GCM + Argon2id, admin-gated restore, staging и restart/swap. Документация также заявляет сохранение pre-restore data и запрет restore при несовместимой major version.

**Для нас:** backup manifest должен явно перечислять включённые данные и секреты; экспорт за пределы ПК требует шифрования; restore — проверить до замены, подготовить rollback и отклонять неподдерживаемую версию. Полная криптографическая/архивная безопасность выбранного кода не проверялась. AGPL noted только для будущей IP-проверки: код не используется.

### 5.1. Clean-room синтез

1. Оперативная coordination store: task/run/session/inbox/outbox/heartbeat/lease/event/receipt; долговременная БЗ: только принятые и версионируемые записи; приватный контекст агента не повышается автоматически.
2. Межагентное сообщение — транспорт/уведомление; authoritative task state — отдельная запись состояния с историей. Устаревшие heartbeat/lease отображать как stale/unknown; claim дополнить fencing generation, проверяемой при каждом изменении.
3. Запись в БЗ — capture с происхождением → draft → проверки privacy/scope/conflict → review/accept → immutable revision/supersedes. Модели могут предлагать и ранжировать; не являются approver фактов.
4. Переносимость требует owner-selected data root вне install path и versioned export/import/restore. Один SQLite/WAL файл не становится multi-PC sync только потому, что лежит на общем диске.
5. Отдельно показывать backup scope и наличие secrets; не передавать полный backup/полную историю облачному агенту или внешней модели автоматически.

### 5.2. Качество и границы

Это точечный R2 pass, не полный аудит доноров. Выбранные sources статически прочитаны; builds, tests, GitHub Actions run, releases, complete dependency/advisory review, Windows E2E и adversarial concurrency/recovery testing не выполнялись. GitHub search дополнительно показал `colemclauchlan/agentic-os`, но `git ls-remote` вернул `Repository not found`; выводы по нему исключены. Поиск не exhaustive: search API не показал totals/pagination. Лицензии проверены по pinned LICENSE snapshot и не являются юридическим заключением. Ни один продукт/стек не выбран; требований и implementation readiness это не меняет.

## 6. Captain Memo: cross-AI corpus, homework и work-board (2026-11-16)

**Идентичность и доказательства.** Текущая default branch `master` сверена через `git ls-remote --symref`: `f04261f697a378fa4df5bc515fe811ccbb488cd7`. Проверены pinned [README](https://github.com/kalinbogatzevski/captain-memo/blob/f04261f697a378fa4df5bc515fe811ccbb488cd7/README.md), [work-note store](https://github.com/kalinbogatzevski/captain-memo/blob/f04261f697a378fa4df5bc515fe811ccbb488cd7/src/worker/work-notes.ts), [PreToolUse hook](https://github.com/kalinbogatzevski/captain-memo/blob/f04261f697a378fa4df5bc515fe811ccbb488cd7/src/hooks/pre-tool-use.ts), [auth gate](https://github.com/kalinbogatzevski/captain-memo/blob/f04261f697a378fa4df5bc515fe811ccbb488cd7/src/shared/worker-auth.ts), выбранные [lease tests](https://github.com/kalinbogatzevski/captain-memo/blob/f04261f697a378fa4df5bc515fe811ccbb488cd7/tests/unit/work-notes.test.ts) и [auth tests](https://github.com/kalinbogatzevski/captain-memo/blob/f04261f697a378fa4df5bc515fe811ccbb488cd7/tests/unit/worker-auth.test.ts). Лицензия — Apache-2.0 по pinned [LICENSE](https://github.com/kalinbogatzevski/captain-memo/blob/f04261f697a378fa4df5bc515fe811ccbb488cd7/LICENSE). Код и тесты не запускались.

**Подтверждённые решения:**

- Один локальный worker координирует несколько AI-клиентов через MCP и нативные lifecycle hooks. Память, метаданные и временные work notes принадлежат worker; рабочие заметки в выбранном коде хранятся через KV-port, имеют `session_id`, intent, paths/topics, TTL, heartbeat/age и опциональные repo/branch/dirty/PID сведения.
- Отдельная очередь `homework` хранит идею, которую надо отложить, с понятным циклом `open → claimed → done`; это хороший UX-паттерн для защиты текущей задачи от внезапного переключения на новую просьбу.
- Конфликт определяется не только glob-файлами, но также темой, репозиторием и смысловой близостью. Протухшие или повреждённые claim entries фильтруются/удаляются при чтении; тесты фиксируют TTL, heartbeat, reap и сообщения о конфликте.
- Короткая session-start инструкция сообщает, какие операции поддерживает конкретный AI; unsupported integration использует ручной MCP/skill fallback вместо притворного авто-подхвата.

**Критические границы применимости для нашего Windows-first проекта:**

1. README этой ревизии прямо говорит: process lookup для guard на Linux; macOS lookup написан, но не проверен; Codex/Gemini claims на Windows дают только предупреждения. Это advisory work board, не cross-process lock и не безопасная изоляция. В `pre-tool-use.ts` заявлен fail-open контракт: outage worker, ошибка payload и timeout не должны блокировать запись. Для нас такой механизм может информировать, но защиту должны обеспечивать отдельный worktree на агента, точная зона файлов и обязательный gate, не зависящий от board.
2. В `worker-auth.ts` есть per-install token, timing-safe compare и owner-only файл; однако default mode — `warn`, где tokenless HTTP-запрос обслуживается и только логируется. Тест явно проверяет такое поведение. Режим `enforce` надо включать отдельно. Это полезная миграционная совместимость, но не подходит как наш default: координатор/локальный API должен отказывать при неавторизованном запросе, а status UI — показывать деградацию.
3. README рекомендует hosted Voyage embedder; chunks отправляются внешнему провайдеру, а `CAPTAIN_MEMO_EMBED_REDACT=1` включается отдельно. Local sidecar — опция с заметной стоимостью/предпосылками. Поэтому метка local-first не означает local-processing-by-default. Для нашей настройки default должен быть локальный, egress — видимо разрешаемый и журналируемый.
4. Автосбор transcript/notes от нескольких AI удобен, но широкая индексация повышает риск секретов, личных данных и prompt injection в память. Не индексировать всё подряд: source allowlist, классификация, secret scan, provenance, retention/forget и ручное продвижение в общий канон нужны до авто-захвата.
5. Межмашинная функция у автора отделена в коммерческий Fleet; README описывает запросы/ответы с атрибуцией источника и отказ от автоматического объединения памяти. Это интересный паттерн federated query без общего truth, но не равно автономной переносимой синхронизации; paired device получает тот же tool access, что и локальный клиент.
6. Для native Windows x64 используется Bun, SQLite/vector native extension и Scheduled Task; `win32-arm64` не поддерживается. Это конкретный integration example, не основание выбирать стек для V2.

### 6.1. Решение для нашей подборки

Captain Memo — **сильный UX/operational-flow reference**, но **не security blueprint** для нашего проекта. Забираем как идею раздельные active claims vs homework vs permanent memory, heartbeat/stale display, topic-aware collision notice, source attribution и provider-capability fallbacks. Перепроектируем enforcement, default auth, Windows process identity, egress, automatic capture, per-agent authorization и portable multi-PC sync. Ни один из этих feature claims не принят как требование; общий coordinator остаётся DRAFT/NOT READY.

**Предел проверки:** README + выбранные source/test файлы статически просмотрены на одной текущей pinned ревизии; test claims в исходниках не запускались, GitHub Actions result не проверялся, весь install/upgrade/security surface не аудировался, Windows E2E не выполнялся. Версия package на pin — `0.58.9`, Bun `>=1.1.14`; версия быстро меняется, для будущего выбора нужна свежая проверка. Никаких donor files, prompts или dependencies в V2 не добавлено.

---
**Продолжение:** разделы 7–8 (подборка решений под потребности V2 и полномочия/credentials агентов) вынесены в отдельную запись `agent-coordination-solutions` (`knowledge/records/agent-coordination-solutions.md`) для соблюдения дефолтного бюджета контекста БЗ.
