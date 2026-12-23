# T-475 — Bound Local CI Studio inputs and isolate corrupt plans

Статус: in_progress

## Зона файлов

- `tasks/T-475-studio-input.md`

- `scripts/local-ci/dispatcher.mjs`
- `scripts/local-ci/studio.mjs`
- `scripts/local-ci/studio.html`
- `scripts/local-ci/studio.test.mjs`
- `docs/local-ci-studio.md`

## Приёмка

- LCI-04.3. Повреждённый план не скрывает соседние запуски, действия отклоняются без записи.
- Отчёт ограничен до разбора, ошибка блокирует проверку, HTTP с телом не меняет очередь.
- Проверка `node --test scripts/local-ci/*.test.mjs`. Учётные данные сессии рассматриваются отдельно.
