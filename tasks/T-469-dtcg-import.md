# T-469 — Validate DTCG token paths and isolate imported values

Статус: in_progress

## Зона файлов

- `tasks/T-469-dtcg-import.md`

- `control-center/design-system/variables-importer.mjs`
- `control-center/test/design-system.test.mjs`
- `scripts/df.ps1`
- `tests/df-design-regressions.ps1`

## Приёмка

- DS-01 / WB-08. Проверить сегменты путей и имена режимов до записи, отделить составные значения от входных данных и сохранить совместимость с плоским экспортом и вложенными группами.
- Отклонить дубли, конфликт группы и токена, некорректный JSON. Проверить код 1 и JSON-диагностику без изменения файла назначения через df design import-variables.
- Повторить проверку контраста и обратного импорта. Исходная оценка P0 не считается доказанной этими тестами.
