# Уроки Zero-Audit-Debt v2.1 и иммунной петли Auto-Calibrate

- Статус: принятый урок (`T-461..T-511`, `2026-12-23`).
- Связь: `Auto-Calibrate` (`ac.cmd`, FTS5 SQLite) + `config/audit-registry.json` (`12` классов / `30` дефектов).

## Системные замки класса ошибок
1. **Реестр и статические гейты (`T-497..T-508`):** `verify-audit-registry.ps1` (`0` предупреждений), `verify-layer-boundaries.mjs` (AST-границы слоёв `8/8`), `verify-anti-fake-green.ps1 -ScanRepoDefaults -Mode Block`, `verify-architecture-budget.ps1` (`< 1500 LOC`), `verify-studio-registry.ps1` и контекстный `DOCS-SSOT` в `df-docs-and-gc-regressions.ps1`.
2. **Fail-closed по умолчанию:** новые инструменты Control Center регистрируются в SSOT `tool-auth-policy.mjs`; `merge_group` и `npm ci --ignore-scripts` закреплены в `quality-gate.yml`; `df-mcp.ps1` отвергает повреждённый `capability-map.json` даже при явном `-ExpectedCatalogSha256`.

## 8 закреплённых операционных уроков (в базе `Auto-Calibrate`)
1. **Алиас `ac` в PowerShell:** голое `ac` перехватывается встроенным `Add-Content` и виснет на `stdin`. Всегда вызывать **`ac.cmd`** (а при сложных `<`/`>`/`"` аргументах — напрямую `node ac.mjs`).
2. **Multi-PATH `Get-Command` на Windows / CI:** на `windows-2025` `Get-Command python` возвращает массив из `hostedtoolcache` и `WindowsApps` stub. Всегда пропускать `Get-Command` через `Select-Object -First 1` (и фильтровать `WindowsApps` для Python).
3. **Оболочки после `git worktree remove`:** gitignored `control-center/node_modules` и `dist/` оставляют пустые папки, блокируя `pre-commit` (`WORKTREE-AUDIT=BLOCKED`). Всегда проверять остаток, удалять оболочку и выполнять `git worktree prune`.
4. **Свежесть бандла после `git rebase`:** rebase обновляет mtime исходников `src/ui/*`, и `studio-readiness.ps1` честно блокирует устаревший `dist/app.html` (`stale_ui_bundle`). После rebase всегда пересобирать `npm run ds:generate && npm run build`.
5. **Default-Deny SSOT и тесты:** локального `authPolicy` в модуле недостаточно для `runtime-default-deny-auth.test.mjs` — обновлять `tool-auth-policy.mjs`; синтетическим тестам задавать `authPolicy: 'public-read'`.
6. **Rollup-карточки и EOL:** обновлять статусы карточек строго по явному списку ID (без широких масок `T-4*.md`) и сохранять `LF` + завершающий `\n`.
7. **Fail-fast CLI до subprocess:** проверять пользовательские аргументы до вызова `git rev-parse` (`control.mjs`), чтобы тесты вне корня репозитория возвращали предсказуемый код ошибки.
8. **Полный скан конфликт-маркеров и бюджет LOC:** перед коммитом всегда выполнять `git grep -n -E '^(<{7}|>{7}) '` (поймало второй конфликт в `spec/СОСТОЯНИЕ.md:7`) и удерживать `app.mjs < 1500 LOC`.

## Дисциплина очереди (WIP-лимит)
Не накапливать более **2–3 открытых PR** одновременно: закрывать хвост старых веток до старта новой крупной кампании и объединять связанные правки одного контура в логический пакет до открытия PR.
