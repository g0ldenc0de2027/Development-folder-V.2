# T-254 — DF Control Center P1 security, entrypoint path handling, and atomic installer

Статус: done

## Цель

Устранить все P1-дефекты безопасности и надёжности `DF Control Center` (`V319-CC-01`):
- корректный запуск `mcp-server.mjs` на путях с пробелами и кириллицей (`fileURLToPath` через экспортированный `isDirectEntrypoint`);
- серверная валидация `inputSchema` (`validateToolArgs`) и write-авторизация через непроницаемый для модели session token (`_appToken` + `confirmAction: true` для разрушительных/командных операций);
- экранирование XSS в collision-баннере (`delivery-views.mjs`) и `fmtResetCountdown` (`components.mjs`);
- расширенное редактирование секретов (`AKIA`, `AIza`, JWT, case-insensitive key-value, connection strings) и нормализация `normalizeRepoPath` / `isCtrl03ProtectedPath` против path-traversal;
- строгая allowlist-валидация расширений (`ctrl03Safe`), `validateTicketTestCommand` и `FR-009` отказ при отсутствии явного `kbRoot` без тихой подмены соседним репозиторием;
- loopback-проверка `ANTIGRAVITY_LS_ADDRESS` перед отправкой CSRF-токена (`isLoopbackAddress`);
- атомарная установка с staging/rollback, ownership-маркером (`.df-control-center-managed`), исправленным `-SkipNpmInstall` и удалением захардкоженных путей в `scripts/install-control-center.ps1`.

## Зона файлов

- `control-center/src/core/adapters.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/redaction.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/components.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/test/control-center.test.mjs`
- `scripts/install-control-center.ps1`
- `tasks/T-254-control-center-security-p1.md`

## Приёмка

- Все unit и stdio MCP E2E тесты Control Center (`npm test`), включая запуск в пути с пробелами и кириллицей, проходят без ошибок.
- Инсталлятор `scripts/install-control-center.ps1` проверяет ownership-маркер, выполняет staging + сборку + тесты до замены целевой директории и откатывается при ошибке.
- Полный `scripts/quality-gate.ps1` на worktree `T-254` завершается со статусом `QUALITY-GATE=PASS`.
