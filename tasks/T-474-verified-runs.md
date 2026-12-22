# T-474 — Bind Local CI admission to persisted dispatcher runs

Статус: in_progress

## Зона файлов

- `tasks/T-474-verified-runs.md`

- `scripts/local-ci/dispatcher.mjs`
- `scripts/local-ci/studio.html`
- `scripts/local-ci/studio.test.mjs`
- `docs/local-ci-dispatch.md`

## Приёмка

- LCI-04, части 1–2. Поддержать полное имя репозитория и прежние идентификаторы.
- Сохранять passed только при согласованном плане, попытке, доказательствах и нулевых кодах. Проверить устаревшую ревизию, несовпадение платформы и SHA, повтор и перезапуск.
- Пилот на синтетических данных, без публикации и изменения внешних разрешений.
