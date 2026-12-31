# T-600 — UI XSS, Desktop Parity, ARBITER Events Pagination, Click Guards & CSS Blockers

- **Статус**: in_progress
- **Ветка**: `task/T-600-ui-xss-desktop-parity-arbiter-logs`
- **Цель**: Исправить замечания A3-аудита Волны 3 (`DF-A3-03`, `DF-A3-04`, `DF-A3-05`, `DF-A3-15`, `DF-A3-16`, `DF-A3-21`): (1) привязать `app_read_log` и `app_read_artifact` к `logs-scoreboard` и заменить математический символ `≣` на `≡` в `capabilities.json`; (2) добавить `provider_id`/`model_id`/`created_at_utc` проекцию в `readArbiterDetailsFromDisk` (`desktop/src/main.mjs`); (3) расширить `listEvents`/`listEventsPage` фильтрами и пагинацией (`taskId`, `runId`, `eventType`, `correlationId`, `beforeSeq`, `afterSeq`), добавить индекс `idx_events_type` и флаги в `orchestrator/src/cli.mjs`; (4) экранировать числовые/расчётные поля в `operations-views.mjs` и добавить бейдж `Тариф: fallback`; (5) отложить `URL.revokeObjectURL`, проверять `ok/skipped/isError` в `check-cli-freshness`, `refresh-usage`, `ticket-cmd`, `read-ticket-artifact` и сбрасывать `signalsDrawerOpen`/`sharedKbModalOpen` в `close-modal`; (6) устранить хирургические блокеры `DS-SLOP-09`, `DS-SLOP-10` и пурпурный градиент/тень `.cc-logo` в `control-center/src/ui/styles.css` без ломки макета (полная миграция 133 legacy-цветов и 268 warnings, а также файл-уровневые эвристики `DS-SLOP-02`/`DS-SLOP-16`, честно оставлены отдельной L2-задачей без добавления `styles.css` в `ds:audit`).

## Зона файлов

- `control-center/capabilities.json`
- `control-center/package.json`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/t600-ui-parity-guards.test.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/ledger/schema.mjs`
- `orchestrator/src/ledger/state-machine-helpers.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `tasks/T-600-ui-xss-desktop-parity-arbiter-logs.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build`
- `node --test --test-timeout=60000 control-center/test/t600-ui-parity-guards.test.mjs control-center/test/desktop-cc-parity.test.mjs`
- `npm --prefix orchestrator test`
- `npm --prefix desktop test`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json`
- `git diff --check` and `git ls-files --eol`
