# T-279 — Context Compiler (ctxpack.json), Параллельный write_set DAG, Lead Write-Capable и CR-Engine

Статус: done

## Цель

Устранить деградацию контекста и конфликты параллельной записи роя: реализовать компилятор ограниченного контекста `ctxpack.json`, планировщик параллельного DAG только для включённых `🟢` ИИ с `Resource Governor`, поддержку режима `Lead Write-Capable` и движок реакций на изменение спецификации в полёте (`CR-Engine`).

## Ключевые механизмы и доноры

- **Context Compiler (`ctxpack.json`) & Prompt Cache Hygiene (`WorkBuddy ORCHESTRA v3.0`, `OpenHands/OpenHands`, `github/spec-kit`):** сборка пакета `<= 4K–8K` токенов с placeholder-маршрутизацией (`{{SPEC:...}}`, `{{CONTRACT:...}}`, `{{LESSON:...}}`) и AST-картой `tree-sitter RepoMap` при жёстком неравенстве бюджета (правила `T_rules` и критерии приёмки не усекаются никогда; переполнение логируется в `dropped[]` или возвращает `BLOCKED_CONTEXT`). Ограничение скиллов (`<= 3` / `<= 1500t`), строгий запрет fuzzy-кэша для генерации кода и изоляция ключей prompt-кэша по `(project, scope, spec_epoch, model)`.
- **Parallel `write_set` DAG Scheduler & `Resource Governor`:** одновременный запуск **только явно включённых (`enabled = 1`) и исправных (`🟢 GREEN`)** ИИ на непересекающихся `write_set` (без искусственного потолка 2–6), сериализация общих путей, ограничение слотов по свободному RAM/CPU хоста и контракты хуков по образцу `openai/symphony` (`WORKFLOW.md`: `after_create`, `before_run`, `after_run`).
- **Lead Write-Capable & `N=1` Scaling Heuristic (`gastownhall/beads`, `Tencent/LoopForge` концепция):** `Lead` может брать задачи на собственном `write_set`, не пересекающемся с активными воркерами, с обязательным кросс-ревью другого Главного ИИ (`self_review = false`). Топология hub-and-spoke с `Artifact Bus` (ссылки SHA вместо переписки); по умолчанию `N=1` на карточку с авто-откатом класса задач к `N=1`, если рой не даёт `>= +20%` прироста first-pass приёмки за 2 итерации.
- **`CR-Engine` (`spec_epoch` Blast-Radius, `Gemini-4-Hydrogen`, `ZCode GLM-5.3`, `Fission-AI/OpenSpec`):** при изменении требований инкрементируется `spec_epoch`, формируется дельта `openspec/changes/CR-NNNN/` и активные задачи классифицируются на `UNAFFECTED`, `SOFT_STALE` (дельта-ребейз в черновике оркестратора), `INVALIDATED` (архив в `archive/T-NNN-epoch-E` без потери кода + перевыпуск) и `COMPENSATION_NEEDED`.
- **`S2-AUTO Ambiguity Breaker`, `T-000 Contract Freeze` и Bounded `agent-bus` (`Gemini-4-Hydrogen §4.1, §6.3`):** высокий `ambiguity_score` (< 80 токенов) или риск `Standard/Full` запрещают тихую заморозку архитектуры и требуют подтверждения Карточки допущений и сметы; до старта параллельных задач `T-000` хеширует `contracts.lock.json` (`openapi.yaml`, `data-model.md`, миграции, `ADR`, `threat-model.md`); типизированная шина ограничена `max_hops = 4`, `12` сообщениями / `32K` токенов на `thread_id`, обязательным `cc: ["chief_ai"]` и статусом `NON_BINDING_PROPOSAL`.

## Зона файлов

- `orchestrator/src/context/context-compiler.mjs`
- `orchestrator/src/context/repo-map.mjs`
- `orchestrator/src/scheduler/dag-scheduler.mjs`
- `orchestrator/src/scheduler/resource-governor.mjs`
- `orchestrator/src/scheduler/cr-engine.mjs`
- `orchestrator/src/bus/artifact-bus.mjs`
- `orchestrator/test/scheduler-dag-and-cr.test.mjs`
- `tasks/T-279-context-compiler-dag-scheduler-and-cr-engine.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- В тесте параллельного планирования 10+ включённых `🟢` ИИ с непересекающимися `write_set` запускаются одновременно, выключенные и `🔴` не назначаются, а пересечение путей гарантированно ставит задачу в ожидание по DAG.
- Переполнение бюджета контекста никогда не выбрасывает `T_rules` и фиксирует исключённые элементы в `dropped[]`.
- Имитация `CR` в середине волны корректно переводит затронутые задачи в `SOFT_STALE`/`INVALIDATED` с архивацией кода, не трогая `UNAFFECTED` ветки.
