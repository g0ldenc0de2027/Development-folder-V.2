# T-503 — P1 SSRF IPv6/IPv4 Canonical Hardening for platform-adapters.mjs & credential-broker.mjs

Статус: done

## Зона файлов

- `control-center/src/core/platform-adapters.mjs`
- `control-center/test/platform-adapters.test.mjs`
- `orchestrator/src/adapters/credential-broker.mjs`
- `orchestrator/test/adapters-and-broker.test.mjs`
- `tasks/T-503-ssrf-ipv6-platform-adapters-hardening.md`

## Приёмка

- Каноническая 128-битная проверка IPv6 (`BigInt`) и расширенные IPv4 special-use диапазоны в `platform-adapters.mjs` (`M-P1-02`/`ANT-001`/`WBD-004`/`QDR-08`) и `credential-broker.mjs` (`WBD-005`) блокируют `0:0:0:0:0:0:0:1`, `0:0:0:0:0:ffff:127.0.0.1`, `0:0:0:0:0:ffff:7f00:1`, `64:ff9b::/96`, `64:ff9b:1::/48`, `2002::/16`, `100::/64`, `2001:db8::/32`, `192.0.0/24`, `198.18/15`, `224/4`, `240/4`.
- `safeFetch`: расширен `SENSITIVE_REDIRECT_HEADERS` (`x-api-key`, `api-key`, `x-auth-token`, `x-csrf-token`), `canRetry` вычисляется динамически по текущим заголовкам (`QDR-06/07`), дефолт `Accept-Encoding: identity` и пропуск SNI для IP-литералов (`ANT-007`), общий дедлайн на всю цепочку редиректов (`QDR-19`).
- `SafePathIo`: запрет `[\u0000-\u001f\u007f]` (`ANT-014`); `safeExec`: запрет `\r\n` для `.cmd`/`.bat` (`QDR-16`) и абсолютный `%SystemRoot%\System32\taskkill.exe` (`QDR-29`); `SqliteIdempotencyStore`: валидация `dbPath` от control chars/UNC/traversal (`QDR-09`).
- Red→Green регрессионные тесты добавлены в `platform-adapters.test.mjs` и `adapters-and-broker.test.mjs`.
