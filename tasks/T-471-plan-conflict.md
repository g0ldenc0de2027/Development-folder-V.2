# T-471 — Distinguish stale plans from lock contention after timeout

Статус: in_progress

## Зона файлов

- `tasks/T-471-plan-conflict.md`

- `control-center/src/modules/project-analytics.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- После PLAN_LOCK_TIMEOUT при подтверждённой смене версии валидного плана вернуть PLAN_CONFLICT. Повторная запись запрещена.
- При неизменной версии или повреждённом файле сохранить PLAN_LOCK_UNAVAILABLE. Файл, профиль, журнал и чужая блокировка остаются без изменений.
- Проверить npm run setup:dev в control-center. Исходный сбой CI 50876782333 согласуется с задержкой публикации профиля, точная причина в том прогоне неизвестна.
