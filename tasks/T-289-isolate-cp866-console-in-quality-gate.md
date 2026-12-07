# T-289 — Изоляция Win32-консоли для CP866-тестов в параллельном quality-gate

Статус: done

## Цель

Устранить гонку общей Win32-консоли при параллельном выполнении регрессионных наборов (`MaxParallel=4`) в `scripts/quality-gate.ps1`, когда наборы `tests/task-worktree-regressions.ps1` и `tests/task-scope-regressions.ps1` временно переключают кодовую страницу консоли на CP866 во время работы соседнего `tests/df-e2e-blackbox-regressions.ps1`.

## Причина и решение

- В `.worktrees` на путях с кириллицей `tests/task-scope-regressions.ps1` (`[Console]::OutputEncoding = [Text.Encoding]::GetEncoding(866)`) вызывал Win32 `SetConsoleOutputCP(866)` на общей консоли пула `Invoke-RegressionSuitePool`, из-за чего дочерние процессы соседнего сьюта `tests/df-e2e-blackbox-regressions.ps1` кратковременно писали stderr в CP866 (`[90]`), вызывая исключение декодера `[Text.UTF8Encoding]::new($false, $true)` в `Invoke-DfCli`.
- В `scripts/quality-gate.ps1` добавлен флаг `IsolateConsole = $true` (`$psi.CreateNoWindow = $true`) для сьютов, переключающих кодовую страницу консоли (`tests/task-worktree-regressions.ps1`, `tests/task-scope-regressions.ps1`), чтобы их изменения `SetConsoleOutputCP` не протекали в соседние параллельные сьюты.
- В `tests/df-e2e-blackbox-regressions.ps1` `Invoke-DfCli` выровнен по стандарту соседних сьютов (`[Text.UTF8Encoding]::new($false)`) для устойчивости при автономном запуске в терминале с CP866.

## Зона файлов

- `scripts/quality-gate.ps1`
- `tests/df-e2e-blackbox-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-289-isolate-cp866-console-in-quality-gate.md`
- `tasks/INDEX.md`

## Приёмка

- Оба целевых сьюта (`tests/task-scope-regressions.ps1` и `tests/df-e2e-blackbox-regressions.ps1`) и полный параллельный `quality-gate` (в pre-push и в GitHub Actions CI) проходят `31/31` без ошибок декодирования CP866.
- `scripts/verify-task-scope.ps1` и `df task audit` подтверждают строго 4 файла в области задачи `T-289`.
