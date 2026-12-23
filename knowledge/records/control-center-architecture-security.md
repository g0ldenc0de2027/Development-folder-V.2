# ADR: архитектура и безопасность DF Control Center

- Статус: принятое решение (Studio OS V3.27).
- Область: `control-center/`.

## Контекст
Панель `DF Control Center` объединяет 14 модулей управления, MCP App, телеметрию мультиагентного флота, каталог `SKILLS & RULES` (`T-472`), управление переносной общей БЗ и локальный Второй мозг (`T-512`). При росте числа инструментов и поддействий ручные проверки авторизации в модулях приводили к риску пропущенных мутирующих действий и дублирования политик.

## Решение
1. **Единый источник правды (SSOT) Default-Deny (`control-center/src/core/tool-auth-policy.mjs`):** каждое решение авторизации вычисляется для пары `(tool, action)`. Неизвестные инструменты и неизвестные поддействия по умолчанию получают `authenticated-write` (fail-closed). Реестр модулей (`src/modules/registry.mjs`) нормализует имена инструментов в нижнем регистре, проверяет JSON Schema `pattern` до вызова обработчика (`T-468`) и регистрирует модуль атомарно.
2. **Операционные примитивы безопасности (`kernel-primitives.mjs`, `platform-adapters.mjs`):**
   - `SafePathIo` блокирует traversal, зарезервированные имена, ADS, UNC и junction/symlink-побеги.
   - `safeExec` запрещает переопределение окружения, `cmd`-метасимволы и гарантированно завершает дерево дочерних процессов.
   - `safeFetch` защищает от SSRF (включая расширенный IPv6, NAT64, 6to4 и multicast), редиректов на metadata и лживого `Content-Length`, а также снимает `Authorization`/`Cookie`/`Idempotency-Key` при cross-origin редиректе.
   - `SqliteIdempotencyStore` работает в режиме WAL + `STRICT` с 2-phase fencing и маскированием секретов.
3. **Телеметрия и мультиаккаунтный пул квот (`T-496`):** почасовой ряд `hourly24`, атрибуция по волнам `T-NNN`, совокупный пул аккаунтов и регистрация `app_fleet_accounts` в SSOT `tool-auth-policy.mjs`.
4. **Shared KB Gate и Второй мозг (`knowledge-base.mjs`):** подключение переносного vault через `.kb-vault.json`, курсорная пагинация `inbox_list` (защищённая `pattern`), безопасный read-only `local_read` строго по allowlist из `catalog.json` (<= 64 KiB) с вычислением backlinks и связей графа, а также действия `graph`, `radar` и `brief`.
5. **Бюджет архитектуры:** `control-center/src/ui/app.mjs` удерживается ниже 1500 LOC (`1489 LOC`); новые панели выносятся в отдельные view-модули (`local-kb-brain.mjs`, `shared-kb-gate.mjs`, `skills-rules.mjs`).

## Последствия
- Любой новый инструмент Control Center обязан быть внесён в `BUILTIN_TOOL_AUTH_MANIFEST`, что проверяется тестом `runtime-default-deny-auth.test.mjs`.
- Синтетические инструменты в модульных тестах явно объявляют `authPolicy: 'public-read'`.
- `npm run verify` проверяет генерацию дизайн-токенов, сборку `dist/app.html` и все тестовые наборы без сети.
