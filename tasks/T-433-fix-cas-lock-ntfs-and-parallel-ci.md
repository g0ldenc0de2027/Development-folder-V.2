# T-433 — Fix LocalCasCache NTFS lock contention (NEW-09) and overlap Control Center CI check

Статус: merged

## Зона файлов

- `tasks/T-433-fix-cas-lock-ntfs-and-parallel-ci.md`
- `tasks/INDEX.md`
- `control-center/src/core/cache-engine.mjs`
- `.github/workflows/quality-gate.yml`

## Приёмка

- В [control-center/src/core/cache-engine.mjs](../control-center/src/core/cache-engine.mjs) функция `serializeFileMutation` обрабатывает Windows NTFS contention (`EPERM`, `EBUSY`, `EACCES`) наряду с `EEXIST` (deadline `10s`, jitter backoff) и безопасно повторяет `unlinkSync` при освобождении lock-файла — устранена первопричина транзиентного flake `NEW-09: LocalCasCache` в hosted CI.
- В [.github/workflows/quality-gate.yml](../.github/workflows/quality-gate.yml) проверка `Control Center` (`npm ci && ds:check && build && npm test`) выполняется параллельно с `scripts/quality-gate.ps1` внутри единого required job `quality-gate` с раздельным логированием (`##[group]...`) и fail-closed проверкой обоих кодов возврата (скрывает ~`64` с из каждого PR без ослабления branch protection и с сохранением инварианта `G09`).
- Подтверждено локально (`NEW-09` ×3 подряд, `control-center npm test`, `actionlint`, `pre-push quality-gate`) и в hosted CI.
