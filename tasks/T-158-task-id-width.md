# T-158 — Поддержка task IDs шириной от трёх цифр

Статус: in_progress. Исполнитель: HungerG.
Основание: HOOK-01 технического аудита от 2026-11-29.

## Зона файлов

- `.githooks/pre-push`
- `scripts/verify-task-scope.ps1`
- `scripts/task-worktree-audit.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/ide-cache-regressions.ps1`
- `tests/task-scope-regressions.ps1`
- `tests/task-worktree-regressions.ps1`
- `tasks/T-158-task-id-width.md`

## Приёмка

- Pre-push принимает `task/T-NNN`, `task/T-1000` и более широкие числовые ID с необязательным lowercase slug; извлекает полный ID без фиксированной ширины.
- Slug по-прежнему отклоняет пустые значения, ведущие/завершающие/двойные дефисы, uppercase, underscore и другие недопустимые символы.
- `verify-task-scope.ps1` принимает ID от трёх цифр и находит ровно одну matching task card для `T-1000+`.
- Worktree audit сопоставляет branch и physical directory по полному ID шириной от трёх цифр; mismatch шириной `T-1000`/`T-1001` блокируется.
- Регрессии task-scope содержат не менее 11 PASS, task-worktree — не менее 30 PASS; parser покрывает минимум 16 accept/reject refs.
- Quality-gate статически проверяет variable-width parser и отсутствие фиксированного извлечения пяти символов; IDE-cache fixture копирует проверяемый production hook.
- Полный quality gate завершается `QUALITY-GATE=PASS`, `git diff --check` не находит ошибок.
