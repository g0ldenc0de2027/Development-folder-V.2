# T-468 — Enforce declared string patterns before Control Center tool dispatch

Статус: in_progress

## Зона файлов

- `tasks/T-468-schema-pattern.md`

- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/test/design-system.test.mjs`

## Приёмка

- KIMI-06. Проверять pattern до вызова инструмента, включая элементы массива. Некорректный шаблон отклоняет модуль до регистрации. Проверить границы длины, Unicode, пробелы и переводы строк на реальной схеме findingId. Прямой вызов обработчика должен применять тот же формат.
- При дублировании имени, отсутствии обработчика и ошибке чтения метаданных сохранить предыдущий каталог. Разрешить повтор исправленного модуля с тем же ID.
