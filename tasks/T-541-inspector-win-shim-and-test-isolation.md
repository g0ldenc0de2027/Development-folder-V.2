# T-541 — Inspector Windows npm `.cmd` Shim Resolution, 90s Timeout & Regression Test Journal Isolation

Статус: done

## Цель

Устранить 3 боевых замечания, выявленных живым тестовым прогоном `DF Nightly Improvement Audit` (`T-540`):
1. **`spawn codebuddy ENOENT` на Windows**: добавить безопасный shell-free резолвер `resolveWindowsCliInvocation()` в `improvement-inspector-runner.mjs`, который напрямую запускает `.exe` (`mimo.exe`, `kimi.exe`) и разворачивает npm `.cmd`-шимы (`codebuddy.cmd`, `dsh.cmd`, `codex.cmd`, `qodercli.cmd`) в `[process.execPath, scriptPath, ...args]` (без `cmd.exe`, без `shell: true`, с проверкой `..` traversal и symlink).
2. **Таймаут инспекторов**: увеличить `DEFAULT_INSPECTOR_TIMEOUT_MS` с `45000` до `90000` мс и добавить `closeStdin: true` для `workbuddy`, чтобы реальные модели (`hy4.1-flash`, `mimo-v2.6-flash`) не обрывались преждевременно.
3. **Изоляция регрессионных тестов от рабочего журнала**: выставить `$env:DF_SKIP_JOURNAL_HOOK = '1'` в `tests/quality-gate-regressions.ps1` и `tests/task-scope-regressions.ps1` (не трогая `scripts/quality-gate.ps1` и его SHA-256 fingerprint).

## Зона файлов

- `tasks/INDEX.md`
- `tasks/T-541-inspector-win-shim-and-test-isolation.md`
- `control-center/src/core/improvement-inspector-runner.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `tests/quality-gate-regressions.ps1`
- `tests/task-scope-regressions.ps1`

## Приёмка

- `resolveWindowsCliInvocation` корректно разворачивает `.exe` и безопасные npm `.cmd`-шимы, блокирует `..` traversal и симлинки, не трогает non-Windows/абсолютные пути.
- `DEFAULT_INSPECTOR_TIMEOUT_MS === 90000` и `workbuddy` использует `closeStdin: true`.
- `tests/quality-gate-regressions.ps1` и `tests/task-scope-regressions.ps1` изолированы от живого `improvement-journal.sqlite` через `DF_SKIP_JOURNAL_HOOK=1`.
- Все тесты, статические гейты и Hosted CI проходят без регрессий; живой `inspect-pending --max-items 1` получает реальный JSON-вердикт от `WorkBuddy hy4.1-flash`.
