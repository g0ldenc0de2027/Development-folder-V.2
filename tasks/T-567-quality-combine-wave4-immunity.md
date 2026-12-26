# T-567 — DF Quality Combine Wave 4A: Immunity Loop & Pre-Task Recall

- **Статус**: `done`
- **Ветка**: `task/T-567-quality-combine-wave4-immunity`
- **Цель**: Замкнуть цикл иммунитета после каждого исправленного `P0`/`P1`: добавить pure-L1a движок `audit-immunity-logic.mjs` (генератор компактных `Auto-Calibrate` lock-драфтов `<=70` токенов + подбор Class-Level Gate + Pre-Task Recall блок `<=250` токенов), подключить `build_immunity_lock` / `get_pre_task_recall` (`public-read`) и `immunitySuggestion` в `record_fix_outcome`, а также безопасно инжектировать `preTaskRecall` в `task_packet` (`queue-workbenches.mjs`).

## Зона файлов

- `tasks/T-567-quality-combine-wave4-immunity.md`
- `tasks/INDEX.md`
- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/audit-immunity-logic.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/test/audit-combine-wave4.test.mjs`

## Критерии приёмки

- [ ] `audit-immunity-logic.mjs` добавлен в `config/pure-l1a-manifest.json` и проходит `verify-layer-boundaries.mjs` (`0` нарушений): `buildImmunityLockPayload` (`<=70` ток., без секретов и личных путей, class-level gates) и `buildPreTaskRecallBlock` (`<=250` ток.).
- [ ] `improvement-journal.mjs` и `tool-auth-policy.mjs` подключают `build_immunity_lock`, `get_pre_task_recall` (`public-read`) и возвращают `immunitySuggestion` при закрытии `P0`/`P1` через `record_fix_outcome` / `update_status`.
- [ ] `queue-workbenches.mjs` (`task_packet`) добавляет ограниченный `preTaskRecall` без поломки при пустой/отсутствующей БД.
- [ ] `control-center/test/audit-combine-wave4.test.mjs` добавлен в `control-center/package.json` (`scripts.test`) и не содержит буквальных секретных строк.
- [ ] Все тесты, `verify-layer-boundaries.mjs`, `verify-no-shelfware.mjs --mode block`, `ds:check`, `ds:audit`, `build`, cross-review Codex, pre-push и Hosted CI зелёные.
