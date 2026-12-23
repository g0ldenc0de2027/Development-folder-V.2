# T-514 — crossmem brain intelligence xray

Статус: done

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/claim-grounding.mjs`
- `control-center/src/core/context-xray.mjs`
- `control-center/src/core/cross-ide-handoff.mjs`
- `control-center/src/core/kb-contradiction-guard.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/src/ui/views/local-kb-brain.mjs`
- `control-center/test/crossmem-intelligence.test.mjs`
- `tasks/T-514-crossmem-brain-intelligence-xray.md`

## Приёмка

- Адаптированы 4 детерминированных local-first механизма из `WiseYaroslav28/crossmem` (MIT): `claim-grounding.mjs`, `kb-contradiction-guard.mjs` (+ IDF-backlinks), `context-xray.mjs`, живой UI Context X-Ray и баннер противоречий в «Втором мозге».
- Закрыты все 11 замечаний независимого ревью DeepSeek Harness (ReDoS/квадратичные регулярки, доминирование отрицания, тематический фильтр KV, EN declined extensions, загрузка тел записей БЗ с SHA-256 проверкой и кэшем, Hamilton largest-remainder, индексированное сканирование, метаданные `total`/`truncated`, ограниченный кэшируемый обход каталога сессий) + обновление LRU-порядка и кликабельные кнопки конфликтующих записей.
- Все проверки зелёные: `ds:generate`, `ds:check`, `build`, `verify` (`341/341`), `AT-DS-08: PREMIUM`, `AT-DS-11` в бюджете.
