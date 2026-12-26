# T-570 — DF Design Studio v3.0 Wave 1: Design DNA v2, Priority Resolver, Direction Dealer (6→3), Look Ledger, Steering Engine, RU/EN Copy-Lint & Media Registry

- **Статус**: `done`
- **Ветка**: `task/T-570-design-studio-v3-wave1-core`
- **Цель**: Реализовать 100% clean-room ядро `DF Design Studio v3.0` (Волна 1): единый контракт `design.dna.v2` для 6 направлений (сайты, программы, фото, видео, картинки/лого, соцсети/презентации), развязку `16 материалов × 21 макроструктуры × 4 режима поверхности`, 6-уровневый резолвер приоритетов правил, детерминированный `direction-dealer` (6→3) с SQLite `Look Ledger`, 11 обратимых `Steering Verbs` с `inversePatch`, анти-слоп линтер RU/EN копирайтинга и кириллической типографики, контекстный роутер, честный реестр 12 медиа-провайдеров (без утечки ключей) и новую вкладку UI под `ds:audit 10.0/10`.

## Зона файлов

- `tasks/T-570-design-studio-v3-wave1-core.md`
- `tasks/INDEX.md`
- `control-center/design-system/studio-v3-core.mjs`
- `control-center/design-system/look-ledger.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/ui/views/design-studio-v3-tab.mjs`
- `control-center/src/ui/views/design-system-view.mjs`
- `control-center/src/ui/views/app-click-misc.mjs`
- `control-center/package.json`
- `control-center/test/design-studio-v3-wave1.test.mjs`

## Критерии приёмки

- [x] `studio-v3-core.mjs` проходит `verify-layer-boundaries.mjs` (pure L1a, 0 находок).
- [x] `look-ledger.mjs` хранит записи в SQLite WAL (`node:sqlite`), не создаёт файл на чтении и не раскрывает значения API-ключей.
- [x] Все 6 новых действий `app_design_system_action` зарегистрированы, 5 read-only в `public-read`, `record_look_ledger` защищён `_appToken` (`authenticated-write`).
- [x] Новая вкладка `design-studio-v3-tab.mjs` включена в `ds:audit` и проходит **`10.0/10 [PREMIUM] (blockers: 0)`** (0 inline `style=`, 0 эмодзи).
- [x] Все находки Codex cross-review (`P1` × 5 + `P2` × 3) устранены с регрессионными проверками; `verify-no-shelfware.mjs --mode block` и тесты зелёные (финальный push и Hosted CI запускаются следующим шагом).
