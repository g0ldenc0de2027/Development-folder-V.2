# T-466 — Distinguish missing and invalid Studio merge results

Статус: in_progress

## Зона файлов

- `tasks/T-466-studio-merge-result.md`

- `scripts/local-ci/admission.mjs`
- `scripts/local-ci/studio.mjs`
- `scripts/local-ci/studio.test.mjs`
- `docs/local-ci-studio.md`

## Приёмка

- KIMI-07. Обработать недопустимые данные без исключений и вызова геттеров. В studio show отличить отсутствие actual от явного null и других ошибочных значений. Сохранить KEEP_BRANCH при недостатке данных о ветке.
