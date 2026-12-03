# T-202 — Dual-KB 2.0 Schema-1 Compatibility, -AsOf Precision, and SQLite/WAL Hardening

Статус: done

## Зона файлов

- `tasks/T-202-kb2-schema1-asof-wal.md`
- `scripts/lib/KbIndex.psm1`
- `tests/kb2-regressions.ps1`

## Приёмка

- `Invoke-KbAcceptDraft` сохраняет `schemaVersion = 1`, ровно 3 ключа каталога и 8 ключей записи (включая `review = null` при supersede и запрет неподдерживаемого `kind` до записи `.md`) при работе со Schema 1 каталогом, проходя `scripts/kb.ps1 check`.
- Предварительная валидация `-Supersedes` выполняется до создания `.md` файла; запись `knowledge/catalog.json` выполнена атомарно через временный файл и `[IO.File]::Move`; формат временных меток по умолчанию унифицирован с точностью `yyyy-MM-dd'T'HH:mm:ss'Z'`.
- `Search-KbIndex` корректно применяет явный `-AsOf` с `-IncludeWithdrawn`, восстанавливает исторически активные `superseded` записи на момент `-AsOf` и строго ограничивает размер JSON ответа `MaxOutputBytes` даже на первой записи.
- Нативный адаптер `KbSqliteDb` переведён на `sqlite3_close_v2` и безопасный `Dispose()` без исключений; `Build-KbIndex` удаляет устаревшие `-wal`/`-shm` до перемещения индекса; `Build-KbMentalModel` проверяет ACL обоих концов связи (`e_from`, `e_to`); `Format-FtsMatchExpression` учитывает диакритику `\p{M}`.
- Пройдены `kb2-regressions.ps1`, `df-mcp-regressions.ps1`, `df-cli-regressions.ps1`, `df gate -Quick`, `df task scope`, `df doctor -Release` и hosted CI.
