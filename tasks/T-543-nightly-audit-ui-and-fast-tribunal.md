# T-543 — Nightly Audit UI Button, Schedule Badge & Fast Blind Tribunal (`WorkBuddy` + `MiMo` NDJSON)

Статус: done

## Цель

Сделать ночной аудит доступным в 1 клик прямо в UI **«Журнала улучшений»** и ускорить слепой кросс-вендорный трибунал до секунд:
1. **`improvement-inspector-runner.mjs`**:
   - Передавать `--tools "" --max-turns 1` (и `closeStdin: true`) для `workbuddy` (`hy4.1-flash 0.00x`), чтобы слепая проверка не сканировала весь репозиторий.
   - Добавить разбор NDJSON-стрима (`step_start` / `text` / `step_finish`) в `extractInspectorVerdict()` для `Xiaomi MiMo V2.6 Flash` с извлечением `part.text`, `tokensUsed` и `costUsd`.
2. **`improvement-journal.mjs`**:
   - Добавить действие `run_nightly_audit` (`authenticated-write` по Default-Deny) с общим helper'ом посева `seedShelfwareIntoJournal`, пакетной проверкой новых `IMP-NNNN` и честными счётчиками (`inspectedCount`, `unavailableCount`, `failedCount`, `skippedCount`).
   - Добавить read-only `readNightlyScheduleStatus()` для чтения расписания `df-nightly-improvement-audit` (без чтения `config.json`) и отображения бейджа (`03:00 MSK`) в `getSummary`.
3. **`improvement-journal-view.mjs`**:
   - Добавить кнопку **«Ночной аудит (Free)»** (`data-action="imp-run-nightly"`), бейдж расписания (`03:00 MSK`) и компактный баннер результата `ui.nightlySummary` (защита от двойного клика `ui.nightlyBusy`, ноль inline-стилей и эмодзи, `ds:audit = 10.0/10 [PREMIUM]`).

## Зона файлов

- `tasks/INDEX.md`
- `tasks/T-543-nightly-audit-ui-and-fast-tribunal.md`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/ui/views/improvement-journal-view.mjs`
- `control-center/test/improvement-journal.test.mjs`

## Приёмка

- `extractInspectorVerdict` разбирает реальный NDJSON-стрим `MiMo` и возвращает `ok: true`, `verdict`, `tokensUsed`, `costUsd`.
- `workbuddy` получает `--tools "" --max-turns 1` и `closeStdin: true`.
- `run_nightly_audit` классифицирован как `authenticated-write` и возвращает честную сводку No-Shelfware + трибунала.
- UI проходит `ds:audit = 10.0/10 [PREMIUM] (blockers: 0)`, все тесты, `NO-SHELFWARE=PASS` и Hosted CI.
- Живой `inspect-pending --tier cheap --max-items 1 --max-inspectors 2` получает реальные вердикты от обоих инспекторов.
