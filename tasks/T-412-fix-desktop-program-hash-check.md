# T-412 — Align Desktop programSha256 check with optional bundled ui/app.html

Статус: merged

## Зона файлов

- `tasks/T-412-fix-desktop-program-hash-check.md`
- `tasks/INDEX.md`
- `tests/desktop-installer-checks.ps1`

## Приёмка

- Проверка `programSha256` в `tests/desktop-installer-checks.ps1` сверяет точный список и SHA-256 всех установленных программных файлов (`src/main.mjs`, `package.json`, `df-studio-desktop.cmd`, плюс `ui/app.html` при наличии собранного `control-center/dist/app.html`), а сценарий `I04` с явным `-UiBundlePath` проверяет 4-файловую установку и `ui/app.html` хэш независимо от состояния `control-center/dist/app.html`.
- `tests/desktop-installer-checks.ps1` проходит как без `control-center/dist/app.html`, так и с ним; `scripts/quality-gate.ps1` проходит полностью со статусом `PASS`.
