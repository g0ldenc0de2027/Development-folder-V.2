# T-470 — Preserve incomplete CI rollback and support explicit recovery

Статус: in_progress

## Зона файлов

- `tasks/T-470-ci-recovery.md`

- `scripts/project-ci.ps1`
- `scripts/lib/FactoryCi.ps1`
- `tests/df-factory-ci-checks.ps1`
- `docs/local-ci-factory.md`

## Приёмка

- LCI-03. При неполном откате сохранять блокировку и сведения для восстановления. Блокировать ApplyDigest до завершения восстановления, включая повтор без изменений.
- Проверять хеш журнала, пути и исходные байты. Сохранять сторонние изменения, чужую блокировку и повреждённые копии. Проверить повтор восстановления через CLI на временных данных.
