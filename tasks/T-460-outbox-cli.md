# T-460 — Fix bug outbox publication and CLI exit status

Статус: in_progress

## Зона файлов

- `tasks/T-460-outbox-cli.md`
- `scripts/df.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/lib/DfCliTask.ps1`
- `tests/df-cli-regressions.ps1`
- `orchestrator/src/verify/sealed-vault.mjs`
- `orchestrator/test/bug-outbox-publication.test.mjs`
- `scripts/lib/OperatorDeskLifecycle.ps1`
- `tests/df-desk-checks.ps1`

- `tests/df-readiness-checks.ps1`

## Приёмка

- KIMI-03. Проверять статус повреждённой фикстуры отдельно от readiness. Предупреждения npm в stderr не должны мешать разбору JSON из stdout.

- KIMI-01. Сохранить массив ID при передаче в Node независимо от режима аргументов PowerShell.
- CLI-01. Передать код дочернего процесса при отказе, сохранить успешные вызовы и диагностику.
- WB-01. Проверить одновременный старт писателей и все 1000 записей после повторного открытия.

## Проверка на базе 3b98600

- CLI-01. До правки отсутствующая запись давала KB_NOT_FOUND с exit 0. После правки exit 1. Тестовый gate с exit 37 сохраняет 37.
- KIMI-01. Legacy терял кавычки JSON. Тесты df-desk-checks.ps1 прошли с передачей через stdin, включая откат при ошибке SQLite.
- WB-01. На Node 24.24.0 исходная гонка не воспроизвелась в контрольном запуске. Добавлена инициализация пустой SQLite-базы перед первой транзакцией. Проверена конкуренция до чтения JSON, 10 прогонов по 1000 записей без потерь. Все 84 теста оркестратора прошли вне ограниченной среды. Требуется сверка на исходном окружении WorkBuddy.
