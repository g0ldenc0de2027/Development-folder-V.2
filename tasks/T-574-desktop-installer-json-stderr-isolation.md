# T-574 — Isolate stderr from JSON stdout in desktop-installer-checks.ps1

- **Статус**: `done`
- **Ветка**: `task/T-574-desktop-installer-json-stderr-isolation`
- **Цель**: Устранить хрупкость `tests/desktop-installer-checks.ps1` (склеивание `2>&1` перед `ConvertFrom-Json`), из-за которой `npm notice` в stderr при пересборке `control-center/dist/app.html` ломает разбор JSON-манифеста `build-desktop-installer.ps1 -Json`.

## Зона файлов

- `tasks/T-574-desktop-installer-json-stderr-isolation.md`
- `tasks/INDEX.md`
- `tests/desktop-installer-checks.ps1`

## Критерии приёмки

- [x] `Invoke-DesktopBuild` и проверка `P10` (`$manFullUi`) читают чистый JSON из stdout, перенаправляя stderr в отдельный временный файл и добавляя его в диагностику только при ошибке.
- [x] Добавлена детерминированная регрессия (wrapper со stderr-шумом) + `-RebuildUi -Json` после блока `P10`, чтобы не пропускать `shell-only` проверки на чистом checkout.
- [x] `tests/desktop-installer-checks.ps1` проходит (`31/31, failed=0`), все 3 замечания Codex (`1 P1 + 2 P2`) закрыты.
