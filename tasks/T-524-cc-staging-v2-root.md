# T-524 — Hotfix: honor `DF_CONTROL_V2_ROOT` in `contract-schema-parity.test.mjs` for isolated plugin staging

Статус: done

## Зона файлов

- `tasks/T-524-cc-staging-v2-root.md`
- `tasks/INDEX.md`
- `control-center/test/contract-schema-parity.test.mjs`

## Приёмка

- `control-center/test/contract-schema-parity.test.mjs` вычисляет `REPO_ROOT` через `process.env.DF_CONTROL_V2_ROOT` (аналогично `design-system.test.mjs`), чтобы тесты в изолированном staging-каталоге `scripts/install-control-center.ps1` корректно находили `contracts/*.schema.json`.
- Добавлен class-level guard-тест: любой `control-center/test/*.test.mjs`, резолвящий корень репозитория через `path.resolve(..., '../..')` или `new URL('../../'`, обязан учитывать `DF_CONTROL_V2_ROOT`.
- `scripts/install-control-center.ps1 -Force -StopRunningServer` (без `-SkipTests`) проходит 354/354 тестов в staging и обновляет живой плагин с совпадением SHA-256.
