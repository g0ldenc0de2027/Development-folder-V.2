# T-513 — fleet telemetry executive cockpit

Статус: in_progress

## Зона файлов

- `control-center/scripts/build-ui.mjs`
- `control-center/src/core/multi-account-telemetry.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/fleet-multiaccount-telemetry.test.mjs`
- `tasks/T-513-fleet-telemetry-executive-cockpit.md`

## Приёмка

- В `multi-account-telemetry.mjs` добавлена попериодная разбивка `breakdownByPeriod` (с `cacheWrite` и учётом custom-аккаунтов), приоритет квоты `qoder` и защита от prototype-ключей (`RESERVED_KEYS` + `Object.create(null)`).
- В `styles.css` добавлены компактные RTL-совместимые классы `.fc-*` (семантические токены, логические свойства `start`/`end`, сетка `4px`, `@media (max-width: 520px)`, `prefers-reduced-motion`); `AT-DS-08` — `PREMIUM`.
- В `fleet-economics-panel.mjs` реализован премиальный пульт «Флот и токены» (`overview | tokens | limits | waves | accounts`, donut-кольцо квот, сигнатурные цвета провайдеров, режим `По ИИ / Кэш/Выход`, визуальные бары волн, единый `renderBarSeriesSvg` с `null`-защитой, исправлены `fill-danger`/`pill-danger`, отложенный `revokeObjectURL` при экспорте JSON, `role="group"`/`aria-pressed`/`role="progressbar"`/`scope="col"`) и компактная карточка `renderFleetHeroCard` в `mission-control`.
- В `control-center/scripts/build-ui.mjs` добавлен плагин `tree-shake-mcp-client`, исключающий мёртвый код `@modelcontextprotocol/client`: `dist/app.html` уменьшен с `1197 KB` (`317516 B` gzip) до `1104 KB` (`299919 B` gzip, запас `18085 B` по `AT-DS-11`).
- Закрыты все 11 замечаний кросс-вендорного ревью DeepSeek Harness с Red→Green тестами `T-513`; `control-center` `ds:check` + `build` + `verify` (`333/333`) — PASS.
