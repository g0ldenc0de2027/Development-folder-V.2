# T-180 — Fix push-size pipe deadlock and BaseRef range scoping

Статус: done

## Зона файлов

- `scripts/verify-push-size.ps1`
- `tests/push-size-regressions.ps1`
- `tasks/T-180-fix-push-size-pipe-and-range.md`

## Приёмка

- В `scripts/verify-push-size.ps1` чтение `StandardOutput` и `StandardError` выполняется асинхронно до записи `StdInText` и закрытия `StandardInput`, исключая deadlock буфера канала Windows при большом числе OID.
- При одиночном SHA в `-PushRange` (новая ветка при `pre-push`) и непустом `-BaseRef` диапазон задаётся как `"$BaseRef..$PushRange"` вместо полного сканирования истории.
- `tests/push-size-regressions.ps1`, `tests/df-cli-regressions.ps1` и `tests/quality-gate-regressions.ps1` проходят с кодом `0`, а `git push` ветки `T-180` успешно проходит через `.githooks/pre-push`.
