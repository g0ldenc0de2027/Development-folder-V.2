# T-540 — Automatic Improvement Journal Capture Hooks, Rules & Scheduled Nightly Audit

Статус: done

## Цель

Сделать контур самоулучшения (`T-538` + `T-537`) полностью автоматическим во время работы над задачами и по расписанию:
1. Построить детерминированный CLI-мост `control-center/scripts/improvement-journal-cli.mjs` (по образцу `todo-cli.mjs`, без дублирования логики `improvement-journal.mjs`) для записи `L1` fast-fix, импорта отчётов cross-review, фиксации падений `quality-gate`/тестов, `audit_shelfware` и пакетного запуска бесплатного слоя `WorkBuddy hy4.1-flash (0.00x)`.
2. Подключить нативный `PostToolUse` хук `control-center/hooks.json` (strict protojson `{}`, fail-open, 30s dedupe) для автоперехвата падений `quality-gate.ps1`, `verify-*`, `npm test/build/ds:*` и `node --test`, плюс поставляемые плагином правила `control-center/rules/AGENTS.md` (доставляются инсталлером `scripts/install-control-center.ps1`).
3. Добавить best-effort неблокирующий перехват падений в `scripts/quality-gate.ps1` (с защитой от тестовых temp-репозиториев и `DF_SKIP_JOURNAL_HOOK=1`) и обновить SHA-256 fingerprint в `tests/quality-gate-regressions.ps1`.
4. Закрепить краткую ссылку для CLI-воркеров в `AGENTS.md` (не трогая `rules/RULES.md` и `policy-lock.json`) и зарегистрировать `scripts/improvement-journal-cli.mjs` в `scripts/verify-no-shelfware.mjs`.
5. Настроить опциональную ночную автоматизацию Antigravity (`DF Nightly Improvement Audit`, в состоянии **DISABLED** до ручного включения владельцем).

## Зона файлов

- `AGENTS.md`
- `scripts/install-control-center.ps1`
- `scripts/quality-gate.ps1`
- `scripts/verify-no-shelfware.mjs`
- `tests/quality-gate-regressions.ps1`
- `tasks/INDEX.md`
- `tasks/T-540-auto-journal-hooks-schedule.md`
- `control-center/package.json`
- `control-center/hooks.json`
- `control-center/rules/AGENTS.md`
- `control-center/scripts/improvement-journal-cli.mjs`
- `control-center/test/improvement-journal-automation.test.mjs`

## Приёмка

- `improvement-journal-cli.mjs` поддерживает `record-fast-fix`, `import-audit`, `record-gate-failure`, `audit-shelfware`, `inspect-pending`, `nightly-audit`, `stats`, `list`, `hook-post-tool`.
- `hook-post-tool` всегда возвращает валидный protojson `{}` с exit `0`, отсекает нерелевантные/успешные команды и дедуплицирует повторы на 30 секунд.
- `control-center/hooks.json` и `control-center/rules/AGENTS.md` включены в `$itemsToCopy` в `scripts/install-control-center.ps1`.
- `scripts/quality-gate.ps1` записывает сбои в Журнал без влияния на `$gateExit`, пропуская temp-фикстуры; fingerprint обновлён в `tests/quality-gate-regressions.ps1`.
- Все тесты `improvement-journal-automation.test.mjs`, `quality-gate-regressions.ps1`, `ds:audit`, `NO-SHELFWARE=PASS` и Hosted CI проходят без регрессий.
