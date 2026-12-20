# T-456 — Local CI P1 - durable dispatcher

Статус: in_progress

## Зона файлов

- `tasks/T-456-local-ci-dispatch.md`
- `spec/СОСТОЯНИЕ.md`
- `scripts/local-ci/dispatcher.mjs`
- `scripts/local-ci/dispatcher.test.mjs`
- `docs/local-ci-dispatch.md`

## Приёмка

Владелец утвердил READY для разработки P1 без выпуска. ТЗ DF Local CI 1.0, R05–R09. На синтетическом стенде проверить коллизии регистрации, граф и цикл, 50 повторов, восстановление после аварийного выхода, устаревший ответ и повторяемый импорт 100 записей. Пилотную БД не изменять. Реальные исполнители, сетевые операции и допуск к публикации вне области.
