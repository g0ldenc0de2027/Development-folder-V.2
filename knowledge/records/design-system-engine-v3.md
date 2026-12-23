# Design System Engine v3

- Статус: принятая справка (Studio OS V3.27).
- Область: `control-center/design-system/`, `scripts/lib/DesignEngine.psm1`.

## Состав системы
- **Токены и темы (`generate.mjs`):** 349 токенов, 18 мультиакцентных тем WCAG 2.2 AA + APCA Lc (114 пар контраста), компактный CSS (`~18 KB`, лимит `<= 22 KiB`), 6 детерминированных выходных файлов в `design-system/dist/` с SHA-256 манифестом `tokens.manifest.json`.
- **Anti-Slop Linter v2 (`rules-slop.mjs`):** 35 правил `DS-SLOP-01..35` и независимая 8-осевая рубрика `0..4`.
- **Библиотека компонентов и FSM (`fsm.mjs`, `registry-templates.mjs`):** 14 доступных RTL-совместимых конечных автоматов (клавиатура, права, состояния), 60+ безопасных SVG-иконок `df-stroke-24` и 28 реестровых шаблонов без блокеров Anti-Slop.
- **Безопасные автоисправления (`codemods.mjs`) и визуальный гейт (`visual-gate.mjs`):** детерминированный, идемпотентный `--fix` с `--dry-run` и защитой от traversal/symlink (`DESIGN_FIX_PATH_TRAVERSAL`, `DESIGN_FIX_SYMLINK_REJECTED`); честный `NOT_COVERED` без Playwright.
- **Импорт и превью DTCG (`variables-importer.mjs`):** двунаправленный импорт составных значений, защита от неоднозначных путей и read-only предпросмотр без записи на диск (`T-469`, `T-477`).

## Замок портфельной уникальности (`portfolio-registry.mjs`)
- Исключительный файл-лок использует UUID `lockToken`, монотонный дедлайн `performance.now()` и проверку inode + mtime + полного содержимого записи перед снятием устаревшего лока.
- Транзитные ошибки открытия на Windows (`EEXIST`, `EBUSY`, Windows `EPERM`) повторяются с jitter-backoff; реальный `EACCES` пробрасывается немедленно без маскировки ошибок прав доступа под `PORTFOLIO_LOCK_TIMEOUT` (`T-469`, `T-489`).
- Запись выполняется атомарно через временный файл + `fsync` + `rename` с ограничением максимального размера и отказом от порчи/симлинков.

## Контракты и проверки
- `npm run ds:generate` и `npm run ds:check` обязательны в `control-center-ci` и `npm run verify`.
- Все 7 `design_*` MCP-инструментов требуют привязанной сессии (`MCP_SESSION_UNBOUND` при отсутствии `CallerRole`/`CallerProjectId`, `T-487`).
- Регрессионные наборы: `control-center/test/design-system.test.mjs`, `control-center/test/audit-t490.test.mjs`, `tests/df-design-regressions.ps1`, `tests/design-preview-contract.ps1`.
