# T-276 — Transactional Permits, Budget Invariant (CPAO), Outbox и Codex Pilot Protocol

Статус: done

## Цель

Замкнуть финансовые, транзакционные и протокольные инварианты ядра `ARBITER` (`orchestrator/`): ввести таблицы `permits` и `reservations` с атомарным потреблением в одной транзакции с `dispatch`, 4-стадийный журнал эффектов с `LastBootUpTime` / `PID+StartTime` восстановлением и строгий парсер ответов воркеров по урокам ручного пилота OpenAI Codex.

## Ключевые механизмы и доноры

- **Budget Invariant (`WorkBuddy ORCHESTRA v3.0`, `Manus R3`, `Enderfga/claw-orchestrator`, `paperclipai/paperclip`):** строгое неравенство допуска `settled + unresolved_liability + active_reservations <= approved_cap(project, spec_epoch)`; учёт `UNKNOWN != 0` по наихудшей оценке, инкрементальное списание в ходе прогона, аннулирование резервов при смене `spec_epoch` и расчёт `CPAO`.
- **Single-TX Permit & Outbox:** `dispatch_intent + permit_consumed + budget_reservation + event` фиксируются в одной SQLite WAL транзакции (`BEGIN IMMEDIATE`, CAS `expected_version`, неизменный `operation_key` и SHA-256 `card_hash`).
- **4-State Effect Journal & Crash Recovery (`DeepSeek v1.0`, `Qoder v2.0`, `gastownhall/beads`):** разделение осей `lifecycle / effect (NONE|POSSIBLE|APPLIED|INDETERMINATE) / cancel_intent` и `stop_epoch`; при старте сверка `Win32_OperatingSystem.LastBootUpTime`, проверка живых процессов по `PID + StartTime`, явный пересчёт лизов после Sleep/Hibernate; таймаут -> `POSSIBLE`, `INDETERMINATE` блокирует retry до доказанного `no_effect_proven`.
- **Codex Manual Pilot Protocol:** обязательный эхо-ACK первой строкой (`Назначение подтверждаю — T-NNN / rN / attempt K / provider`), привязка утверждений `C1..Cn` к артефактам `S0..Sn`, отказ при неизмеренных заявлениях о скорости, разделение `Attempt vs Revision` и карантин расхождений при повторной отправке с тем же ID.
- **Семантика `Pause` vs `Interrupt` и `SIGKILL -> server_restart` (`OpenHands/software-agent-sdk::F05`, `temporalio/temporal`, `langchain-ai/langgraph`):** чёткое разграничение `/pause` (даёт текущему tool-шагу завершиться и пережить `SIGKILL` в статусе `paused`) и `/interrupt` (отмена `<= 5с` с записью `InterruptEvent` + `AgentErrorEvent` на том же `tool_call_id` для безопасного `resume`); коды `409` при конкурентном `/run` и `429` при превышении `max_concurrent_runs`; классификация `SIGKILL` во время tool-шага как `recovery_reason: "server_restart"` (`retryable: false`).

## Зона файлов

- `orchestrator/src/ledger/schema.mjs`
- `orchestrator/src/ledger/permits.mjs`
- `orchestrator/src/ledger/budget-tx.mjs`
- `orchestrator/src/ledger/pilot-parser.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/telemetry-store.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `orchestrator/test/permits-and-recovery.test.mjs`
- `docs/roadmap.md`
- `CHANGELOG.md`
- `tasks/INDEX.md`
- `tasks/T-276-arbiter-permits-outbox-and-budget-tx.md`

## Приёмка

- Невозможно перевести задачу в `DISPATCH` без свободного `permit` и прохождения `settled + unresolved_liability + active_reservations <= approved_cap`.
- Инъекция сбоя (таймаут после внешнего вызова или перезагрузка ОС) переводит run в `INDETERMINATE` / сверку `LastBootUpTime + PID+StartTime` без повторного двойного списания.
- `pilot-parser.mjs` отклоняет ответы без `Assignment-Echo ACK`, без ссылок `S0..Sn` или с неизмеренными обещаниями производительности.
- Все unit и chaos-тесты в `orchestrator/` проходят через `npm test`.
