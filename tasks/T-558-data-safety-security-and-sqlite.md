# T-558 — Wave 3: Data Safety, Rollback, DR, Loopback Security & SQLite Concurrency

- **Статус**: `done`
- **Ветка**: `task/T-558-data-safety-security-and-sqlite`
- **Цель**: Усилить безопасность данных и откаты в `install-control-center.ps1`, `build-desktop-installer.ps1`, `ProjectHandover.psm1`; закрыть DNS-rebinding в `desktop/src/main.mjs` (`Host` header check при `!allowLan`); исправить конкурентность SQLite, `wal_checkpoint`, owner-token локи, detached HEAD, утечки сокетов и лимиты тела в `credential-broker.mjs`.

## Зона файлов

- `tasks/T-558-data-safety-security-and-sqlite.md`
- `tasks/INDEX.md`
- `scripts/install-control-center.ps1`
- `scripts/build-desktop-installer.ps1`
- `scripts/lib/ProjectHandover.psm1`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/code-graph-store.mjs`
- `control-center/src/core/commercial-ideas-store.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/sqlite-wal-valve.mjs`
- `control-center/src/core/worktree-guard.mjs`
- `control-center/src/core/platform-adapters.mjs`
- `control-center/src/server/mcp-server.mjs`
- `orchestrator/src/adapters/credential-broker.mjs`
- `control-center/test/code-graph.test.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/backup-folder-picker.test.mjs`
- `control-center/test/platform-adapters.test.mjs`
- `control-center/test/mcp-hygiene-installer.test.mjs`
- `orchestrator/test/adapters-and-broker.test.mjs`

## Критерии приёмки

- [x] `install-control-center.ps1` сохраняет `$backupDir` и `$runDir` при сбое отката (и при пропаже `$backupDir`), исправлен `-ErrorVariable` (`$null -ne $x -and $x.Count -gt 0`); `build-desktop-installer.ps1` пишет CRLF + UTF-8 `chcp 65001 >nul` `.cmd` лаунчеры, пересобирает `dist/app.html` при более новом `design-system`/`src/ui`/`build-ui.mjs`, выносит удаление бэкапов после `$publishCommitted = $true`; `ProjectHandover.psm1` проверяет EOF/desync в `ReadByte()`.
- [x] `desktop/src/main.mjs` при `!allowLan` возвращает `403 INVALID_HOST_HEADER` на любой не-loopback `Host` header (DNS-rebinding guard), кэширует `catalog.json` по `(size, mtimeMs, ctimeMs)` с LRU + `structuredClone` и безопасно инжектирует `<head>`; добавлены негативные/позитивные тесты (`19/19 PASS`).
- [x] SQLite-хранилища (`code-graph-store`, `improvement-journal-store`, `commercial-ideas-store`), `sqlite-wal-valve`, `config-store` (`ownerWritten` + owner token), `worktree-guard`, `platform-adapters`, `backup-handover` (`integrity` allowlist + pinned key), `mcp-server` и `credential-broker` исправлены и покрыты регрессионными тестами (включая 2-процессный тест конкурентности SQLite).
- [x] Все тесты (`control-center 462/462`, `orchestrator`, `desktop 19/19`), кросс-ревью `qodercli` (`MiniMax-M4 max`), `quality-gate.ps1` и Hosted CI (при PR).
