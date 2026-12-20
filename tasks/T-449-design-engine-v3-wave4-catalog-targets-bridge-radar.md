# T-449 — DF Design Engine v3.0 Wave 4: Catalog v3, `light-dark()` CSS, 8 Full Targets, Dual Bridge, `study` & Upgrade Radar

Статус: merged

## Зона файлов

- `tasks/T-449-design-engine-v3-wave4-catalog-targets-bridge-radar.md`
- `tasks/INDEX.md`
- `spec/design-system.md`
- `docs/skills/df-design-craft/SKILL.md`
- `control-center/design-system/archetypes.json`
- `control-center/design-system/font-pairings.json`
- `control-center/design-system/dataviz-palettes.json`
- `control-center/design-system/motion-presets.json`
- `control-center/design-system/tokens/df.tokens.json`
- `control-center/design-system/generate.mjs`
- `control-center/design-system/targets.mjs`
- `control-center/design-system/variables-importer.mjs`
- `control-center/design-system/study.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/ui/views/design-system-view.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/styles.css`
- `control-center/test/design-system.test.mjs`
- `scripts/lib/DesignEngine.psm1`
- `scripts/df.ps1`
- `tests/df-design-regressions.ps1`

## Приёмка

- Каталог v3 расширен: `archetypes.json` (`18` архетипов, BM25 top hits сохранены), `font-pairings.json` (`20` шрифтовых пар с кириллицей и 10 локалями), `dataviz-palettes.json` (`7` colorblind-safe OKLCH палитр), `motion-presets.json` (`linear()` springs, `@starting-style`, `interpolate-size`, Anchor Positioning, 1px dark specular highlight с `prefers-reduced-motion`).
- Токены и CSS 2026: добавлены семантические `--df-radius-*`, `--df-font-*`, `--df-surface-specular` и маркер Display-P3; `df-tokens.css` переведён на `light-dark()` (снижение размера с `21836 B` до `~18 KiB`, строго `< 22 KiB`, `349` токенов, `18` схем PASS).
- Компилятор `targets.mjs` расширен до 8 полных таргетов (`tailwind-v4`, `ts`, `flutter`, `xaml`, `swiftui`, `compose`, `cli`, `variables`); удалена обрезка `.slice(0, 24)` в Flutter/XAML, добавлены `@theme inline` + `@custom-variant dark` + `@layer` в Tailwind v4.
- Добавлены `variables-importer.mjs` (двусторонний импорт DTCG/Penpot/Figma Variables с fail-closed T0 WCAG+APCA гейтом) и оффлайн clean-room `study.mjs`, подключённые в CLI (`df design import-variables`, `df design study`; top-level команд по-прежнему `22`, MCP инструментов `41`).
- В `DF Control Center` добавлены вкладка «Каталог v3» и интерактивный «Радар модернизации» (баннер + модальное окно «Да, модернизировать» / «Отложить» / «Нет, скрыть» с сохранением в `control-config.json`).
- Все тесты (`design-system.test.mjs`, `npm test`, `df-design-regressions.ps1`, `df-cli-regressions.ps1`, `df-architecture-checks.ps1`, `AT-DS-08`, `AT-DS-11`) и GitHub CI PASS.
