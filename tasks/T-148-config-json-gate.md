# T-148 — Синтаксическая проверка JSON-конфигураций

Статус: in_progress. Исполнитель: HungerG.
Основание: JSON-часть GATE-01 аудита Gemini 4 Neon от 2026-11-28.

## Зона файлов

- `scripts/quality-gate.ps1`
- `scripts/verify-runtime.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/ide-cache-regressions.ps1`
- `tasks/T-148-config-json-gate.md`

## Приёмка

- Синтаксическая проверка включает каждый отслеживаемый JSON во всём репозитории, включая вложенные каталоги, декодирует строго из байтов UTF-8 без replacement и BOM и сверяет полный JSON manifest с независимым `git ls-files`.
- Обязательные манифесты из прежнего списка остаются обязательными.
- Невалидный JSON, невалидный UTF-8, BOM UTF-16/UTF-32/UTF-8 или отсутствующий обязательный манифест останавливают gate; реальные mutations подтверждают все отказы.
- Синтаксическая проверка включает все отслеживаемые `.ps1` и `.psm1` без исключений; регрессия исполняет реальный production gate в `-PowerShellSyntaxOnly`, сверяет полный manifest с независимым `git ls-files`, проверяет reachable top-level `try`, запрещает script-level ранний `return/exit`, любые `trap`, success в main catch, выходы из функций, статические `Environment.Exit`, динамические/braced/scoped записи `$gateExit`, переназначение `$PowerShellSyntaxOnly` и `$repoRoot` с любым scope, module-qualified и quoted-invocation команды, dynamic scriptblock casts, `ParseInput`/`GetScriptBlock`, session-state mutation и `Set-Item`/`Remove-Item`/`Clear-Item` с критическими именами, включая `-LiteralPath Variable:\…`, а также отклоняет повреждённые файлы обоих расширений; syntax-only режим выдаёт отдельный `QUALITY-GATE-SYNTAX=PASS`, но не полный `QUALITY-GATE=PASS`.
- Регрессия содержит реальные selective-`trap`, selective-scan, cleanup-reset, braced/dynamic/scoped-reset, отдельные function-exit и `Environment.Exit`, syntax-only-reassignment, scoped/module-qualified/`Set-Item -LiteralPath`/dynamic/session-state critical-state, repository-root-reassignment и JSON mutations на отдельном Git-клоне: каждая fail-open control воспроизводится, а текущая проверка AST обязан её отклонить; invalid UTF-8 и отсутствие обязательного manifest подтверждаются точными диагностическими сообщениями.
- Production gate остаётся исполнимым из вложенного Git-фикстура с литеральными квадратными скобками в пути; runtime verification разрешает корень только через `Resolve-Path -LiteralPath`. Дочерние PowerShell-процессы не наследуют `GIT_*`, а после identity validation собственные прямые Git-процессы gate и Git-consuming tools получают `GIT_CONFIG_NOSYSTEM=1` и пустой `GIT_CONFIG_GLOBAL`; прямой Git-процесс дополнительно получает явный working directory репозитория, а identity validation не ослабляется.
- Reparse-guard разрешает только проверенный точный тег ProjFS для каталогов и файлов, продолжая отклонять junction, symlink и неизвестные теги; реальная ProjFS-фикстура подтверждает tracked content и TemporaryRoot production gate, а её недоступность является ошибкой, а не `NOT COVERED`. History probes ограничивают вывод одной записью и не буферизуют весь набор refs/history.
