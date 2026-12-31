# Спецификация: DF Studio Desk (Операторский контур DF-only, Пульт ИИ и 4 мульти-режима)

**Статус:** READY (спецификация и контракты, 6/6 решений владельца утверждены 2026-12-15 в [исторической карточке T-403](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/e9c5e5881a3e95777c6a608d17e5ff3ad826cf8f/tasks/T-403-operator-desk-spec.md); сводная запись — [rollup](../tasks/archive/rollup-T-001-T-589.md)) / DRAFT (реализация Фаз 1–3 на `Layer A` и Фазы 4 на `Layer BC_v2` строго после гейта `ADR-01`)

**Цель:** перенести всё ежедневное общение оператора (Разработчик, Менеджер, Администратор) с флотом ИИ из разрозненных внешних IDE-чатов внутрь самой **Папки Разработки** (`DF Control Center` + `desktop/src/main.mjs` + `df` CLI) по принципу «IDE выключена, 0 ручного копипаста, все решения привязаны к точному `SHA` и `permit_id`».

---

## 1. Утверждённые решения владельца (6/6, 2026-12-15)

| № | Вопрос чек-листа | Утверждённое решение |
|---|---|---|
| **1** | Главная точка входа и управление флотом | Строгий **`DF-only`**: автономное окно DF (`desktop/src/main.mjs` на `127.0.0.1` + `DF Control Center`) + CLI `df desk`, **без** чата и зеркала в IDE; двухуровневый **Пульт ИИ (`ВКЛ / ВЫКЛ` + `👑 Главный`)** и **4 мульти-режима** |
| **2** | Режим операторов (3–6 мес.) | **2А — Соло-владелец:** линза подачи `viewLens` + серверная политика `gate_type`, без фиктивных логинов/ACL до Фазы 5 (другие лица не предусмотрены) |
| **3** | Дежурный координатор / `👑 Главный ИИ` | **3В — Ручной выбор на Пульте ИИ** перед стартом волны/задачи (система запоминает последний выбранный `👑` и позволяет переключить его в 1 клик) |
| **4** | Срок хранения (TTL) сырых диалогов (`CEM-004`) | **4А — `90 дней` активно** в локальном `dataRoot` DF → далее в локальный архив или очистку по подтверждению, **с поддержкой как ручной, так и автоматической очистки** |
| **5** | Политика платных API (Фаза 4, после `ADR-01`) | **5Б — Автозапуск подзадач в пределах заранее выданного лимита (`reservations`)** для режима `👑 Главный ИИ + Воркеры`, затем жёсткий **`Hard Stop`** с ожиданием владельца |
| **6** | Критерий авто-экспорта в Git (`tasks/T-NNN-dialog.md`) | **6А — Только финальные итоги, утверждённый синтез и решения (`G4`/`G7`/`G9`/`G10`)** без промежуточных реплик и переделок |

---

## 2. Нормативные требования (`DESK-001`..`DESK-013`)

- **`DESK-001` (Контур DF-only и безопасный стриминг).** Оператор взаимодействует с DF исключительно через автономное десктоп-окно (`desktop/src/main.mjs`, привязка `127.0.0.1` + одноразовый `launchToken`) и CLI (`df desk`, `df ask`, `df approve`). Внешние IDE выступают только подчинёнными исполнителями (`Контур B`), без собственного операторского чата или зеркала. Живой поток событий использует `fetch()` + `ReadableStream` (NDJSON в стиле `AG-UI`) с заголовком `Authorization` и резервным `events.after` polling; браузерный `EventSource` с передачей токена в URL/HTML/`localStorage` запрещён.
- **`DESK-002` (Трёхзонная память Single-Writer без дублирования правды).**
  1. **Зона 1 — Локальный `dataRoot` DF** (проверен `assertSafeNtfsDataRoot`, вне Git продукта и облачных папок): append-only треды `df.dialog.v0` (`thread.meta.json`, `M-0001_HUMAN.md`, `M-0002_AI_v1.md`, `Q-0001.md`, `DEC-0001.md`, лимит тела `<= 32 КиБ`, далее `attachments/`, `LF`, вычисление `body_sha256` без поля `body_sha256`, обязательная секция `## Оператору`) и реестр `<DF_DATA_ROOT>/dialog/ai-roster.json`. При расхождении файла и SQLite-индекса побеждает файл.
  2. **Зона 2 — `ARBITER` `runtime.sqlite` (`orchestrator/src/ledger/`):** существующие таблицы (`permits`, `reservations`, `waves`, `tasks`, `assignments`, `reviews`, `merge_train`, `events`, `bus_messages` с `CHECK (binding = 0)` строго для агент-агент обмена) + 3 пересобираемые индексные таблицы `operator_threads`, `operator_messages`, `operator_decisions` (`df desk reindex`, Фаза 3). Отдельная БД `desk.sqlite` запрещена.
  3. **Зона 3 — Git-репозиторий продукта:** курируемые `spec/`, `tasks/T-NNN-dialog.md` (строго финальные итоги, утверждённый синтез и гейты `G4`/`G7`/`G9`/`G10`), `plan/`, `knowledge/` и `project-viewer-v2-owner-decisions.json`.
- **`DESK-003` (Честная 2-осевая модель соло-владельца).**
  1. *Ось 1 (`viewLens`):* `manager | developer | admin` — меняет порядок/глубину подачи (`role_details`) и правую панель инспектора, не меняя и не скрывая полномочия.
  2. *Ось 2 (серверная политика `gate_type`, fail-closed):* `auto` (read-only вопрос, поиск `Dual-KB`, `df gate -Quick`, сборка `context-pack`, повтор теста в рамках согласованного `write_scope`), `permit` (явный 1-клик `issuePermit` для перевода вопроса в задачу, `task_dispatch`, раздельных кнопок `G4`, `G7`, `G9`, `G10`), `admin_2step` (2-шаговое подтверждение с обязательным `rationale` в `events` для правки `rules/`, `policy-lock.json`, лимитов бюджета, допуска новых провайдеров, `df template upgrade`), `kill_switch` (немедленный 1-клик отзыв `ISSUED` permits и `cancel_intent = IMMEDIATE`). Многопользовательский режим (`operator_sessions`, ACL, PAM TTL) отложен до Фазы 5.
- **`DESK-004` (8 типов карточек, 3 скоростных режима и несмешение сущностей).** Типы карточек (`intent`): `question` (default для естественного языка, `Fast Path <= 90с`, строго read-only, без `worktree`/`permit`), `spec_intake`, `task_dispatch`, `review`, `approval`, `research`, `audit`, `incident`. Для живого мозгоштурма/отладки действует `Terminal Mode` (`сессия` / `интервью-ТЗ`): всегда привязан к треду, лимит 15 минут с обязательным авто-протоколом (`_vN`) при закрытии или истечении времени. В UI поля ввода имеют две раздельные кнопки: `Отправить (Вопрос)` vs `Запустить по плану`. Четыре сущности (`Dialog`, `Task`, `Owner Decision`, `Evidence`) не смешиваются.
- **`DESK-005` (Двухуровневый Пульт ИИ `ai-roster.json`).** Контракт описан в [ai-roster.v1.schema.json](../contracts/ai-roster.v1.schema.json).
  - *Уровень 1 (глобальный Пульт ИИ):* список всех ИИ (`Antigravity`, `Chat GPT`, `DeepSeek Harness`, `Kimi`, `Qwen`, `WorkBuddy AI`, `Xiaomi MiMo AI`, `ZCode`, а также подключаемые `Codex CLI`, `Claude Code`, `Qoder`, `MiniMax`, `Copilot`) с главным тумблером `enabled_global` (`ВКЛ / ВЫКЛ`), статусом (`online|busy|error|quota_exhausted|offline`), каналом (`EXCHANGE|CLI|API|MANUAL`), семейством модели `vendor_family` (механически обеспечивающим независимое кросс-ревью по `AT-11`), допуском `allowed_data_classes` (механически обеспечивающим изоляцию `strict-local-only` / NDA по `AT-13`, `AT-23`), опциональными квотами параллелизма и таймаута (`max_concurrency`, `timeout_sec`), линзой по умолчанию и выбором `👑 Главного ИИ` вручную перед стартом (сохраняется `last_lead_agent_id`). Выключенный ИИ (`enabled_global: false`) жёстко исключён из всех запусков, включая `[Все ВКЛ]` и `Lead-Worker`.
  - *Уровень 2 (панель адресатов над вводом):* чипы только глобально `ВКЛ` ИИ (`1-на-1`, `[Все ВКЛ]`, пресеты `[Совет ТЗ]`, `[Аудит-команда]`, `[Кодинг]`, `[Волна с Главным]`).
- **`DESK-006` (4 мульти-режима оркестрации при выборе `>= 2` ИИ).**
  1. **`Совет / Консилиум` (`council_blind` / `council_debate`):** Раунд 1 (слепой параллельный запуск на одном `head_sha` без взаимного чтения) → опционально Раунд 2 (обезличенная критика `Участник A`, `Участник B`, ...) → Раунд 3 (Синтез-мастер с таблицами *Консенсус*, *Разногласия (выбор оператора)*, *Уникальные находки*).
  2. **`Роевой аудит` (`audit_duplicate` / `audit_sharded`):** полный независимый проход с дедупликацией по `файл:строка` и кворумом (`K из M` подтверждений) либо секторное разделение по областям (*Безопасность, Архитектура, БД, API, Тесты, UX*); строго read-only.
  3. **`Турнир` (`code_tournament`):** изолированный `git worktree` на каждого выбранного ИИ под явный `permit`, прогон проверок, сравнение diff в DF и вливание одного победителя.
  4. **`👑 Главный ИИ + Воркеры` (`lead_worker_wave`):**
     - Шаг 1: `👑 Главный ИИ` строит `Wave Plan` (подзадачи `T-NNN.1..k`, DAG зависимостей, явный `write_scope`).
     - Шаг 2: Программный `Conflict Guard` (`ARBITER`) блокирует параллельный запуск подзадач с пересекающимся `write_scope` (переводит в последовательную очередь); каждому воркеру выдаётся изолированный `git worktree`.
     - Шаг 3: Воркер исполняет подзадачу, прогоняет проверки и сдаёт `Task Report` через `bus_messages` (`binding = 0`).
     - Шаг 4: Механическая проверка DF (тесты + сборка + границы `write_scope`) идёт **до** ревью Главного (при провале — мгновенный возврат воркеру). При зелёной механике `👑 Главный` выносит вердикт `CHANGES_REQUESTED` (переделка в том же `worktree`), `ACCEPTED` (переход в `merge_train` ветки волны + автовыдача следующей готовой подзадачи освободившемуся воркеру) или `ESCALATE_TO_OWNER`.
     - Шаг 5: Главный ИИ принимает только в *ветку волны*; финальный merge в `main` (`G7`), выпуск (`G9`), приёмка (`G10`), правка `rules/` и расширение бюджета требуют `permit`/`admin_2step` оператора (`READY_FOR_OWNER`).
- **`DESK-007` (Предохранители мульти-режимов).**
  1. *Кворум и таймаут:* при ответе `N` из `M` ИИ оператор может запустить синтез по готовым (`N/M`); опоздавшие добавляются как приложение.
  2. *Анти-петля (`Max Rework = 2`):* при 2 возвратах одной подзадачи с тем же fingerprint срабатывает circuit breaker (переназначение другому `ВКЛ`-воркеру с причиной сбоя или перевод в `NEEDS_OWNER`).
  3. *Запрет слепой приёмки:* Главный ИИ не может поставить `ACCEPTED` при красной механике DF или нарушении `write_scope`.
  4. *Живая смена `👑`:* перевод маркера `👑` на другой `ВКЛ`-ИИ подхватывает состояние волны из `ARBITER` + `df.dialog.v0`.
  5. *Явная кнопка отправки:* отображает число ИИ, режим и доступ (например, `Отправить 8 ИИ · Read-Only · Совет ТЗ`).
- **`DESK-008` (Идемпотентность, разделение `issuePermit` и сбои).** Передача `clientMessageId` и `expectedVersion`; утверждение несёт `operationKey` + `target_sha256` (`issuePermit`: повтор = `duplicate: true`, подмена под тем же ключом = `409 Conflict`). Создание `git worktree` (`dispatchTaskWithPermit`) вынесено за пределы SQLite-транзакции. Сбой старта или обрыв UI переводит состояние в `RECONCILING_UNKNOWN` со сверкой `os_pid` и `pid_start_utc` (продолжение без дубля `worktree`).
- **`DESK-009` (Доверие, санитизация и `CEM-004`).** Три метки доверия (`trusted_operator`, `untrusted_agent_output`, `untrusted_external`), выставляемые только шлюзом DF (текст модели не может создать `permit`, сменить режим или вызвать egress). По `CEM-004` действует 90-дневный активный TTL с ручной и автоматической архивацией/очисткой, которая гарантированно удаляет файлы треда, строки SQLite-индекса, WAL/SHM и временные артефакты; сырые диалоги исключены из Git и `df handover`. Для `MANUAL_RELAY` обязательна санитизация `redaction.mjs` и блокировка при `strict-local-only`.
- **`DESK-010` (Фазирование, бюджет и гейт `ADR-01`).**
  - *Фазы 1–3 (`Layer A READY`):* работают поверх существующих очередей `Паки для заданий ИИ` (`Watch-AgentQueues.ps1`, `Exchange.ps1` с проверкой SHA-256 и карантином расхождений), `CEM M1` (`T-396`) и атомарного расширения `df-mcp` (`34 -> 40` инструментов `dialog_*` с синхронным обновлением `config/capability-map.json` `catalogSha256` и `rules/policy-lock.json` + MCP Elicitation `Form` и `URL Mode`, без deprecated MCP Sampling).
  - *Фаза 4 (`Layer BC_v2`, строго `DRAFT / NOT READY` до `ADR-01`):* подключение `codex app-server`, Claude `--output-format stream-json` + `PreToolUse`/`PermissionRequest` хуков, `ACP`, `UserRejectObservation` и автономного headless-цикла `👑 Главный ↔ Воркеры` открывается только после **30 реальных задач и теста выбора субстрата >= 0.70**. Платные API-подзадачи запускаются в рамках выделенного на волну лимита `reservations`, по исчерпании которого срабатывает `Hard Stop`.
- **`DESK-011` (Независимость ревью и оптимизация кэша).** Для `IN_REVIEW` действует `reviewer_vendor_family != author_vendor_family`; любое изменение `head_sha`/`base_sha` переводит прежнее `APPROVE` в `SUPERSEDED`. Для экономии токенов применяется стабильный префикс `buildPromptCacheKey` (`projectId::scope::specEpoch::modelId` без timestamp/`threadId`/`msgSeq`), `df spec context-pack`, явный список `dropped[]`, WCAG 2.2 AA и `[OWNER-GATE] A4`.
- **`DESK-012` (Верификация и калибровка).** Внедрение проверяется набором `AT-01..AT-24`; гипотезы эффективности (`OAR <= 8 мин`, экономия токенов, снижение `REWORK`) носят статус `CALIBRATING (n < 15)` до накопления 15 реальных задач, при этом 0 утечек секретов, 0 потерянных ограничений в `CEM M1` и 100% привязка `G7/G9/G10` к SHA действуют с первого дня.
- **`DESK-013` (Двойная База Знаний `Dual-KB 2.0` — «Вторая память и Второй мозг»).**
  - *3-контурная архитектура памяти без смешения слоёв:*
    1. *Оперативная память (`df.dialog.v0`, TTL `90` дней)* — рабочие обсуждения, споры ИИ и прогоны воркеров в локальном `dataRoot` (ручная и автоматическая очистка по `CEM-004`).
    2. *Локальная БЗ проекта (долговременная «Вторая память» проекта)* — присутствует в самой `DF` и автоматически создаётся для каждого нового проекта через `df new` (постоянный логический `project_id` + `collection_id`, переносимый независимо от физического пути ПК). Хранит только проверенные (`accepted`) `ADR`, инварианты, грабли/инциденты, контракты и бизнес-термины данного проекта.
    3. *Общая БЗ портфеля (`Shared Portfolio KB`)* — сквозные проверенные практики и уроки всех проектов с явной классификацией и ACL (`portfolio-general`, `internal`, `project-confidential`, `restricted`).
  - *4-шаговый цикл «Второго мозга» в `Studio Desk` (опирается строго на `READY`-ядро V3 из [spec/portfolio-kb-agent-workflow.md](portfolio-kb-agent-workflow.md)):*
    1. *Pre-Dispatch Grounding (`Recall`):* перед каждым запуском (`1-на-1` и все 4 мульти-режима) Context Assembler автоматически вызывает `df kb recall -IncludeShared` (или MCP `kb_recall` с `includeShared: true`) и `df kb graph` строго в `project_id` активного проекта. При переключении проекта в шапке `Studio Desk` контекст и локальная БЗ переключаются атомарно с нулевой межпроектной утечкой (`project-confidential`/`restricted` fail-closed). Недоступность Общей БЗ явно маркируется статусом `KB_SHARED_UNAVAILABLE` без подмены другой коллекцией. Перед выдачей фрагментов агенту проверяется его `allowed_data_classes` в `ai-roster.json`.
    2. *Zero-Trust и иерархия конфликтов памяти:* любой подтянутый фрагмент БЗ передаётся модели как недоверенные данные (`untrusted_external`) с provenance (`collection_id`, `record_id`, `rev/sha256`), никогда как системная инструкция. Приоритет при конфликте: (1) ограничения безопасности (`rules/`, `policy-lock.json`) и прямые решения владельца (`owner-provided`, `G4/G7/G9/G10`); (2) утверждённое ТЗ (`spec/`) и `accepted`-записи локальной БЗ активного проекта выше общих рекомендаций портфеля; (3) свежий первоисточник (`AsOf`/`valid-until`) выше устаревшего пересказа; `draft`/ответ ИИ/поисковый хит сами по себе никогда не становятся фактом. Отзыв или обновление pinned общей записи поднимает индикатор `STALE_KB_PIN` в инспекторе без автоматической перезаписи локального ТЗ.
    3. *Чистая фиксация (`Capture` ≠ `Accept` + `Reflect`):* сырой поток диалогов никогда не авто-импортируется в БЗ. В карточке ответа, синтезе `Совета` и вердиктах `G4/G7/G9/G10` доступна 1-клик кнопка «В БЗ проекта» (`df kb capture` с привязкой к `thread_id`/`msg_id`/`head_sha` → подтверждение `df kb accept`). После закрытия волны `Lead-Worker`, инцидента или срабатывания `Max Rework = 2` DF запускает рекомендательный шаг `df kb reflect`, предлагая владельцу 1–3 коротких урока в локальную БЗ, чтобы ИИ не повторяли старые ошибки.
    4. *Контролируемое продвижение (`Promote` ≠ `Admit`):* 1-клик «Продвинуть в Общую БЗ» запускает `df kb promote` → `kb_inbox.py` (без удаления локального оригинала, с проверкой `redaction.mjs` на секреты/PII/NDA, классификацией, проверкой дублей и противоречий); приём (`admission`) выполняется отдельной проверкой владельца.
  - *Честная граница `v2.0 DRAFT`:* удалённый cloud publisher, embeddings, OCR/ASR, парсеры бинарных документов в воркерах и автономная запись агентов в БЗ остаются `DRAFT / NOT READY` (как в [spec/portfolio-kb-agent-workflow.md](portfolio-kb-agent-workflow.md)).

---

## 3. Контракты и индекс `ARBITER` v3

- Карточка ответа оператора: [contracts/dialog.v1.schema.json](../contracts/dialog.v1.schema.json) (`$id: "dialog.v1"`, `additionalProperties: false`).
- Реестр Пульта ИИ: [contracts/ai-roster.v1.schema.json](../contracts/ai-roster.v1.schema.json) (`$id: "ai-roster.v1"`, `additionalProperties: false`).
- Производные таблицы в `ARBITER` `runtime.sqlite` (подключаются в Фазе 3 поверх `SCHEMA_VERSION = 2` и пересобираются из файлов через `df desk reindex`):

```sql
CREATE TABLE IF NOT EXISTS operator_threads (
    thread_id           TEXT PRIMARY KEY,
    project_id          TEXT NOT NULL,
    kb_collection_id    TEXT,
    task_id             TEXT REFERENCES tasks(task_id),
    intent              TEXT NOT NULL CHECK (intent IN (
                            'question','spec_intake','task_dispatch',
                            'review','approval','research','audit','incident'
                        )),
    dispatch_mode       TEXT NOT NULL CHECK (dispatch_mode IN (
                            'single','council_blind','council_debate',
                            'audit_duplicate','audit_sharded','code_tournament','lead_worker_wave'
                        )) DEFAULT 'single',
    lead_agent_id       TEXT,
    target_agents_json  TEXT NOT NULL DEFAULT '[]',
    quorum_policy       TEXT NOT NULL DEFAULT 'all_or_manual',
    title               TEXT NOT NULL,
    state               TEXT NOT NULL CHECK (state IN (
                            'OPEN','AWAITING_HUMAN','DISPATCHED',
                            'VERIFYING','RESOLVED','REJECTED'
                        )) DEFAULT 'OPEN',
    spec_epoch          TEXT NOT NULL DEFAULT 'v1',
    summary_compact     TEXT NOT NULL DEFAULT '',
    summary_msg_seq     INTEGER NOT NULL DEFAULT 0,
    file_dir_rel        TEXT NOT NULL,
    expected_version    INTEGER NOT NULL DEFAULT 1,
    created_at_utc      TEXT NOT NULL,
    updated_at_utc      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS operator_messages (
    msg_id              TEXT PRIMARY KEY,
    thread_id           TEXT NOT NULL REFERENCES operator_threads(thread_id),
    seq_in_thread       INTEGER NOT NULL,
    client_message_id   TEXT UNIQUE,
    parent_dispatch_id  TEXT,
    round_no            INTEGER NOT NULL DEFAULT 1,
    blind_alias         TEXT,
    author_kind         TEXT NOT NULL CHECK (author_kind IN ('HUMAN','AI_AGENT','SYSTEM_GATE')),
    author_id           TEXT NOT NULL,
    trust_level         TEXT NOT NULL CHECK (trust_level IN (
                            'trusted_operator','untrusted_agent_output','untrusted_external'
                        )),
    kb_shared_status    TEXT NOT NULL CHECK (kb_shared_status IN (
                            'AVAILABLE','KB_SHARED_UNAVAILABLE','DISABLED','NOT_QUERIED'
                        )) DEFAULT 'NOT_QUERIED',
    channel             TEXT NOT NULL CHECK (channel IN ('UI','CLI','IDE_RELAY','MANUAL_RELAY','SYSTEM')),
    body_rel_path       TEXT NOT NULL,
    card_json           TEXT,
    run_id              TEXT REFERENCES runs(run_id),
    body_sha256         TEXT NOT NULL,
    created_at_utc      TEXT NOT NULL,
    UNIQUE (thread_id, seq_in_thread)
);

CREATE TABLE IF NOT EXISTS operator_decisions (
    decision_id         TEXT PRIMARY KEY,
    thread_id           TEXT NOT NULL REFERENCES operator_threads(thread_id),
    msg_id              TEXT NOT NULL REFERENCES operator_messages(msg_id),
    gate_type           TEXT NOT NULL CHECK (gate_type IN (
                            'DISPATCH','SCOPE_EXPAND','G4_SPEC','G7_MERGE','G9_RELEASE','G10_UAT','POLICY_ADMIN','KILL_SWITCH'
                        )),
    decision            TEXT NOT NULL CHECK (decision IN ('APPROVED','REJECTED','NEEDS_REWORK')),
    permit_id           TEXT REFERENCES permits(permit_id),
    operation_key       TEXT NOT NULL UNIQUE,
    target_sha256       TEXT NOT NULL,
    rationale           TEXT,
    created_at_utc      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_op_threads_proj_state ON operator_threads(project_id, state);
CREATE INDEX IF NOT EXISTS idx_op_msgs_thread_seq ON operator_messages(thread_id, seq_in_thread);
CREATE INDEX IF NOT EXISTS idx_op_decisions_thread ON operator_decisions(thread_id, gate_type);
```

---

## 4. Дорожная карта реализации (Phase 0–5)

1. **Phase 0 (Регламент Day-1, 0 кода):** формат `df.dialog.v0` в локальном `dataRoot`, `Terminal Mode` (15 мин + авто-протокол), 6-парный пилот `CEM M1`.
2. **Phase 1 (`Layer A` CLI и агрегатор):** команды `df desk / df ask / df approve`, `ai-roster.json` (`ВКЛ/ВЫКЛ` + ручной `👑`, `vendor_family`, `allowed_data_classes`), пре-диспатч вызов `Dual-KB` (`df kb recall -IncludeShared` с пометкой `KB_SHARED_UNAVAILABLE`), агрегация `Паки` (8 каталогов) + `_RELEASE_V318_HUB` + `owner-decisions.json`, 90-дневный TTL с ручной и автоочисткой (`CEM-004`).
3. **Phase 2 (`Layer A` UI `Studio Desk`):** представление в `DF Control Center` + `desktop/src/main.mjs` (`127.0.0.1` + `launchToken` + `fetch`/`ReadableStream`), 3-полосная `Decision Queue`, Пульт ИИ (`ВКЛ/ВЫКЛ` + `👑`), матрица 4 мульти-режимов и `Lead-Worker Board` («прозрачное стекло» по клику), diff viewer, `Manual Relay`, карточка `Dual-KB 2.0` и индикатор `STALE_KB_PIN` в правом инспекторе, 1-клик `df kb capture` / `df kb reflect` / `df kb promote` / `df template capture`.
4. **Phase 3 (`Layer A+` MCP и индекс):** `df-mcp` (`34 -> 40`) с обновлением `catalogSha256` + `policy-lock.json`, MCP Elicitation, миграция `ARBITER` v3 + `df desk reindex`.
5. **Phase 4 (`Layer BC_v2`, строго после `ADR-01`):** `codex app-server`, Claude `stream-json`+Hooks, `ACP`, `Conflict Guard`, `UserRejectObservation`, авто-кросс-ревью, автономный headless-цикл `👑 Главный ↔ Воркеры` в пределах `reservations` + `Hard Stop`.
6. **Phase 5 (`Multi-User`, по триггеру 2-го человека):** `operator_sessions`, реальная аутентификация, ACL и PAM TTL (`15–30 мин`).

---

## 5. Матрица приёмки (`AT-01..AT-24`)

| ID | Проверяемый инвариант | Ожидаемый результат |
|---|---|---|
| `AT-01` | Пути с кириллицей и пробелами | Корректная работа CLI/Bridge/UI без искажения путей и UTF-8 |
| `AT-02` | Сценарий «IDE выключена, 0 копипаста» | Полный цикл от вопроса до приёмки внутри автономного окна DF |
| `AT-03` | Безопасный default NL-ввода | Ввод вопроса без «Запустить по плану» не создаёт ветку/`worktree`/`permit` |
| `AT-04` | Идемпотентность `operationKey` | Повтор = `duplicate: true`; подмена тела = `409 Conflict` |
| `AT-05` | Попытка эскалации текстом модели | Инструкции смены прав/выдачи `permit` в ответе игнорируются |
| `AT-06` | Разделение `G4` ≠ `G7` ≠ `G9` ≠ `G10` | Строго раздельные кнопки и решения на каждом гейте |
| `AT-07` | Сбой старта (до `permit`, до `worktree`, после `worktree`) | Переход в `RECONCILING_UNKNOWN`, отсутствие дублей `worktree` |
| `AT-08` | Перезапуск UI при работе воркера | Воркер продолжает работу; новый старт UI восстанавливает статус |
| `AT-09` | Безопасность стриминга | `launchToken` отсутствует в URL, HTML, `localStorage`, логах и буфере |
| `AT-10` | Устаревание ревью при новом коммите | Смена `head_sha`/`base_sha` переводит `APPROVE` в `SUPERSEDED` |
| `AT-11` | Независимость ревью | `reviewer_vendor_family != author_vendor_family` |
| `AT-12` | `Conflict Guard` до merge | Пересечение редактируемых путей поднимает предупреждение до слияния |
| `AT-13` | `strict-local-only` + `MANUAL_RELAY` | Выдача пакета во внешний Web-ИИ заблокирована |
| `AT-14` | `redaction.mjs` перед `MANUAL_RELAY` | Секреты вырезаются или блокируют выдачу пакета до показа |
| `AT-15` | `CEM M1` `STALE`-проверка | Изменение 1 байта в выбранном фрагменте без смены `HEAD` даёт `STALE` |
| `AT-16` | Пересборка индекса SQLite | `df desk reindex` полностью восстанавливает индекс из файлов `df.dialog.v0` |
| `AT-17` | Data Governance (`CEM-004`, 90d TTL / ручная и автоочистка) | Очистка удаляет файлы, строки индекса, WAL/SHM и кэш без следов |
| `AT-18` | Аварийный Kill-Switch | 1 клик отзывает `ISSUED` permits и пишет событие в хеш-цепь `events` |
| `AT-19` | Тумблер `ВЫКЛ` в `ai-roster.json` | Выключенный ИИ исключён из `[Все ВКЛ]` и волны `Lead-Worker` |
| `AT-20` | Слепой `Совет / ТЗ`, `Роевой аудит` и кворум `N/M` | Изоляция в Раунде 1; синтез по готовым (`N/M`) при таймауте части ИИ |
| `AT-21` | `Conflict Guard` и `write_scope` в `Lead-Worker` | Пересекающиеся `write_scope` ставятся в очередь; выход за пределы отклоняется до Главного |
| `AT-22` | `Max Rework = 2`, бюджет `Hard Stop` и `main` | 2 возврата стопорят петлю; при исчерпании `reservations` — `Hard Stop`; в `main` только с `permit` |
| `AT-23` | `Dual-KB` изоляция проектов (включая `df new`) и `KB_SHARED_UNAVAILABLE` | Переключение проекта в Studio Desk переключает `project_id` и локальную БЗ с 0 межпроектной утечкой; `capture` пишет строго в inbox активного проекта; при недоступности Общей БЗ явно выдаётся `KB_SHARED_UNAVAILABLE` без подмены |
| `AT-24` | Чистота «Второй памяти», zero-trust KB и `STALE_KB_PIN` | Сырой чат не попадает в БЗ автоматически (`capture` ≠ `accept`, `promote` ≠ `admit`); инъекция внутри KB-записи трактуется как `untrusted_external` и не создаёт `permit`/egress; устаревший общий pin поднимает `STALE_KB_PIN` без перезаписи локального ТЗ |

---

## 6. Границы заимствования (Правило 19)

Вся архитектура опирается исключительно на идеи, паттерны протоколов и механизмы (без копирования кода, промптов и ассетов внешних проектов). Подробный разбор 20+ открытых решений GitHub (`openorchestrator`, `agentglass`, `Superset`, `vibe-kanban`, `1code`, `Roo-Code`, `plandex`, `ag-ui`, `humanlayer`, `agent-inbox`, `MCP Elicitation`, `codex app-server`, `Claude Code Hooks/stream-json`, `ACP`, `paperclip`, `OpenHands`, `beads`/`gastown`) и сравнительный синтез 8 исследований ИИ зафиксированы в мастер-документе:
- локальном исследовательском архиве (каталог «Общение оператора с DF», файл `2026-12-15_Antigravity_Мастер-архитектура-общения-оператора-с-DF-и-ИИ_v2.1_DF-only-Пульт-ИИ-и-4-мульти-режима.md`).
