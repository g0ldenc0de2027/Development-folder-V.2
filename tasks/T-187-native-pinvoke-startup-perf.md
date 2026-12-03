# T-187 — Replace Roslyn Add-Type with Reflection.Emit P/Invoke in kb.ps1 and ide-cache.ps1

Статус: in_progress

## Зона файлов

- `tasks/T-187-native-pinvoke-startup-perf.md`
- `scripts/kb.ps1`
- `scripts/ide-cache.ps1`

## Приёмка

- В `scripts/kb.ps1` нативный счётчик hardlink (`GetFileInformationByHandle`) переведён с `Add-Type` (Roslyn) на `Reflection.Emit` P/Invoke с тем же fail-closed контрактом (`KB_HARDLINK`, fallback в `fsutil`).
- В `scripts/ide-cache.ps1` детектор `Test-ProjectedDirectory` (`CreateFileW` + `GetFileInformationByHandleEx`) переведён с `Add-Type` (Roslyn) на `Reflection.Emit` P/Invoke без изменения поведения.
- Все 91 регрессий БЗ (`tests/kb-regressions.ps1`), `tests/ide-cache-regressions.ps1`, `tests/quality-gate-regressions.ps1` и полный `quality-gate` зелёные с ускорением холодного старта.
