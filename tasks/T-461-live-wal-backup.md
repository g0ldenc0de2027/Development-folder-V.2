# T-461 — Verify live SQLite WAL backup and restore across PowerShell modes

Статус: in_progress

## Зона файлов

- `tasks/T-461-live-wal-backup.md`
- `tests/df-backup-regressions.ps1`

## Приёмка

- KIMI-02. В режимах Legacy и Standard проверить резервную копию при открытой записи SQLite. Восстановленная база проходит integrity_check, содержит подтверждённую строку и исключает незавершённую.
