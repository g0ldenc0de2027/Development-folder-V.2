# T-458 — Local CI P3 - isolated offline runners

Статус: in_progress

## Зона файлов

- `tasks/T-458-offline-runners.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/local-ci-offline.md`
- `scripts/local-ci/offline.mjs`
- `scripts/local-ci/offline.test.mjs`
- `scripts/local-ci/offline-matrix.mjs`
- `scripts/local-ci/offline-guest.mjs`
- `scripts/local-ci/offline-tools.mjs`
- `tests/df-factory-regressions.ps1`

## Приёмка

READY P3 от владельца. R14–R18. Изолированные синтетические проекты, девять профилей в обоих режимах. Проверить блокировку при нехватке ресурсов, несовместимости инструментов и повреждении кеша, восстановление и отсутствие вывода секретов. Отдельно учитывать реальные прогоны SDK. Без выпуска и подключения рабочих продуктов.
