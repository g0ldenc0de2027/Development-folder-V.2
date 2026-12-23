# T-426 — Fix install-control-center.ps1 to include design-system and run ds:generate

Статус: merged

## Зона файлов

- `tasks/T-426-fix-control-center-installer-ds-generate.md`
- `tasks/INDEX.md`
- `scripts/install-control-center.ps1`
- `tests/desktop-installer-checks.ps1`

## Приёмка

- В [scripts/install-control-center.ps1](../scripts/install-control-center.ps1) каталог `'design-system'` добавлен в `$itemsToCopy`, а перед `& npm run build` добавлен guarded-вызов `& npm run ds:generate` при наличии `design-system/generate.mjs`.
- В [tests/desktop-installer-checks.ps1](../tests/desktop-installer-checks.ps1) добавлена регрессионная проверка копирования `'design-system'` и порядка `npm ci -> ds:generate -> build -> test -> prune`.
- Подтверждено локально и в hosted CI: `tests/desktop-installer-checks.ps1`, `verify-task-scope.ps1 -TaskId T-426`, `task-worktree-audit.ps1`, `quality-gate.ps1` и живое обновление локального плагина `%USERPROFILE%\.gemini\config\plugins\df-control-center`.
