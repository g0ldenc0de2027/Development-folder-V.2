# T-501 — Zero-Audit-Debt v2.1 (Wave 5 / Phase 2): L1b Platform Adapters & SQLite WAL IdempotencyStore

Статус: done

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/platform-adapters.mjs`
- `control-center/test/platform-adapters.test.mjs`
- `tasks/T-501-l1b-platform-adapters-sqlite-wal.md`

## Приёмка

- Добавлен модуль `control-center/src/core/platform-adapters.mjs` без единой новой npm-зависимости (`node:sqlite`, `node:fs`, `node:child_process`, `node:dns/promises`, `fetch`):
  - `SafePathIo`: `resolveContainedPath` + `writeNewFileExclusive` (`O_CREAT|O_EXCL`, проверка `(dev, ino)`, запрет traversal/reserved/ADS/UNC/drive-relative/symlink-junction).
  - `safeExec`: `argv[]`-контракт, блокировка `.cmd`/`.bat` метасимволов, case-insensitive `env` allowlist, байтовый `maxBufferBytes`, tree-kill (`taskkill /T /F`), резолв по `exit` + grace против зависаний на потомках.
  - `safeFetch`: ручные редиректы + DNS-пиннинг SSRF-защиты (IPv4/IPv6/abbreviated/octal/hex/metadata/nip.io), байтовый лимит декодированного потока, ограниченный `Retry-After` и ретраи только с идемпотентностью.
  - `SqliteIdempotencyStore`: принудительный `WAL`-режим (fail-closed), `STRICT`-таблицы с `CHECK`, `schema_version` handshake (`SCHEMA_VERSION_TOO_NEW`), 2-фазный `BEGIN IMMEDIATE` `claim / commit / replay / reapExpiredInFlight / gcExpiredDone`, fencing token и редакция секретов до записи.
- Добавлены регрессионные и интеграционные тесты `control-center/test/platform-adapters.test.mjs` (включая реальный Windows junction, потомка, удерживающего stdout, локальный HTTP-сервер с redirect/stream-bomb/429 и crash-recovery в дочернем процессе).
