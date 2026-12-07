# T-274 — Добавить ИИ `Muse Wonder Full (Max)` и `Ergo` в парк `DF Control Center` (`21` провайдер)

Статус: done

## Цель

Добавить два новых встроенных ИИ в каталог `DF Control Center` (`providers-catalog.json` и `pricing-catalog.json`):
- **Muse Wonder Full (Max)** (`muse-wonder`, вендор `meta`, каналы `CLI / API / IDE`, модели `muse-wonder-full-max`, `muse-wonder-full`, `muse-wonder`, reasoning efforts `low..max`, тарифы `$/1M`).
- **Ergo (Amazon)** (`ergo`, вендор `amazon`, каналы `API / CLI / IDE`, модели `amazon/ergo-1.0`, `global.amazon.ergo-1.0`, поддержка в `Kiro`, тарифы `$/1M`).

## Зона файлов

- `control-center/providers-catalog.json`
- `control-center/pricing-catalog.json`
- `control-center/test/control-center.test.mjs`
- `CHANGELOG.md`
- `tasks/T-274-control-center-add-muse-and-ergo.md`
- `tasks/INDEX.md`

## Приёмка

- В `control-center/providers-catalog.json` зарегистрированы `muse-wonder` (`Muse Wonder Full (Max)`) и `ergo` (`Ergo (Amazon)`) с выбором моделей, каналов `IDE / API / CLI` и индикацией 🟢/🔴 (всего `21` встроенный провайдер: `3` Главных + `18` Рабочих).
- В `control-center/pricing-catalog.json` добавлены справочные тарифы `muse-wonder:default` и `ergo:default`.
- `npm run build` и `npm test` в `control-center/` проходят `16/16 PASS`, а также `quality-gate.ps1` и облачный GitHub Actions CI проходят без ошибок.
