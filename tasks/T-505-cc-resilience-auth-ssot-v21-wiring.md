# T-505 — Control Center: аварийная остановка, авторизация и адаптеры v2.1

Статус: done

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/adapters/cli-providers.mjs`
- `control-center/src/core/cli-freshness.mjs`
- `control-center/src/core/process-supervisor.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/test/runtime-default-deny-auth.test.mjs`
- `control-center/test/v21-resilience.test.mjs`
- `tasks/T-505-cc-resilience-auth-ssot-v21-wiring.md`

## Результат

- CDX-007/008. Повторная остановка stop_failed, защита от вытеснения и независимый учёт сохранения паузы, остановки и аудита.
- ANT-009/010, WBD-007. Единая классификация для авторизации и кэша. MiMo contacts/reply требуют токен. Для расширений сохранена проверка ctrl03Safe.
- M-P1-03. npm и DeepSeek используют safeFetch с ограничением хоста и 512 КиБ. planVersion сохранён для совместимости с открытыми формами, поскольку canonicalJsonHash меняет порядок ключей.

## Критерии приёмки

- Повторная остановка `stop_failed` сохраняется в ретенции до успешного завершения, а сбои сохранения паузы/аудита не маскируются.
- Классификация инструментов едина для авторизации и кэша; MiMo contacts/reply требуют токен.
- `npm` и DeepSeek используют `safeFetch` с ограничением хоста и лимитом `512` КиБ.

## Проверка

- Node.js 24.24.0. Целевые тесты runtime-default-deny-auth и v21-resilience прошли 15/15.
- Полный npm test при первом запуске заблокирован отсутствием зависимостей MCP в worktree.
