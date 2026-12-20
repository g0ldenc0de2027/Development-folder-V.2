# Спецификация: DF Design Engine v2.0 (Atelier OS) — автоматизированная дизайн-система Development Folder V2

- **Версия:** `1.0.0-phase0-t405`
- **Дата:** `2026-12-17`
- **Статус:** Фаза 0 + Фаза 0.5 + **все 4 волны v3.0 COMPLETE** (`T-446`: `DNA -> Tokens`, `Portfolio Fingerprint`, 6 `df-studio` MCP, KB canon, skill, `df new`; `T-447`: Code-Ownership Registry 28 шаблонов + `df design add` + `design_registry_get`, 14 FSM, `df-stroke-24` 67 SVG иконок; `T-448`: Anti-Slop Linter v2 `DS-SLOP-01..35` + `--fix` + `visual-gate.mjs` + `design-engine-self-gate`; `T-449`: Catalog v3 18 архетипов + 20 шрифтовых пар + CVD-палитры + CSS 2026 Motion, `light-dark()` + Display-P3 + `--df-radius-*`/`--df-font-*`, 8 полных таргетов включая SwiftUI/Compose без обрезки, `variables-importer.mjs` + `study.mjs`, Catalog v3 Showcase и «Радар модернизации» в DF Control Center) — **`READY`**
- **Нормативная основа:** `RULES 0.6.0` (Правила 6, 7, 14, 15, 16, 17, 19, 20), `ui-ux-modern-craft-canon` (`2026-12-10`)
- **Контекст:** `7. ДИЗАЙН - СИСТЕМА / 2026-12-17_Antigravity_Gemini-4-Neon-High_МАСТЕР-СИНТЕЗ-v2.0_Дизайн-система-DF-V2-и-доноры-GitHub.md` (внешний каталог документации студии)

---

## 1. Утверждённые продуктовые решения владельца (2026-12-17)

1. **Параллельный старт Фазы 0 и Фазы 0.5:** спецификация и 7 JSON-контрактов оформляются одновременно с исправлением 7 багов zero-dep прототипа `design-system/` и его встраиванием в `DF Control Center` в пределах жёсткого бюджета (`<= 120 KiB raw / <= 50 KiB gzip` дельты бандла, Rollback Drill `AC-13`).
2. **Целевой стек Трека B (`ts-web`):** собственный локально владеемый `registry.json` + конечные автоматы (FSM) UI-логики + CSS Custom Properties / Tailwind CSS v4 `@theme` + нативные HTML `<dialog>` и Popover API.
3. **Dual Design-Tool Bridge (NDA `CTRL-02`):** штатным визуальным редактором для `strict-local-only` проектов назначается self-hosted **Penpot + MCP**; облачный Figma MCP допускается исключительно на проектах с `ndaLevel: public | private-cloud-ai-ok`.

---

## 2. Двухтрековая архитектура и 5-плоскостная изоляция

- **Трек A — Ядро студии (`DF Control Center` + `control-center/design-system/`):** zero-dependency Node `>= 22` ESM компилятор/валидатор, встроенный в single-HTML бандл `dist/app.html` с нулевыми внешними сетевыми запросами и CSP.
- **Трек B — Фабрика продуктов (`df new`):** адаптеры под `ts-web`, `flutter-app`, Windows Desktop (`XAML`/`WebView2`), CLI (`NO_COLOR`). Неподдержанные платформы честно помечаются `NOT_IMPLEMENTED` до прохождения платформенных тестов.
- **5 плоскостей изоляции (`DS-04`):**
  1. *Плоскость 1:* Декларативные токены W3C DTCG (`3` слоя) и детерминированный компилятор.
  2. *Плоскость 2:* Чистые DOM/CSS-примитивы и UI-представления (`design-system-view.mjs`) без импортов `node:*`, `fs`, MCP-транспорта или `df-runner`.
  3. *Плоскость 3:* Типизированные ViewModel DTO (`totalCount`, `displayedCount`, `coverage`, честная машина состояний).
  4. *Плоскость 4:* Read-only и config-адаптеры хоста (`modules/design-system.mjs`) с `additionalProperties: false` и границей «Не делает».
  5. *Плоскость 5:* Витрина каталога (`Synthetic preview (fixture-only · read-only)`) и изолированный QA.

---

## 3. Функциональные и нефункциональные требования (EARS + RFC 2119)

- **DS-001 (3-слойный канон токенов):** Система MUST хранить токены строго в трёх слоях (`primitive -> semantic -> component`) по формату W3C DTCG `2025.10`. Введение 4-го слоя в файле токенов запрещено; продуктовые паттерны выносятся в `UI Spec` и `registry`.
- **DS-002 (Идентичность и палитра по Правилу 7):** Каждый проект SHALL фиксировать `identityMode` (`bespoke | family | utility-lite`) и `paletteMode` (`bespoke | family | multi-accent` с 9 акцентами × 2 темы = 18 сочетаний, по умолчанию синяя схема).
- **DS-003 (Управляемая свобода и Design DNA):** При синтезе `bespoke`-дизайна система SHALL формировать `design.dna.v1` по 8 осям (архетип, сетка/ритм, плотность, типографика с `tabular-nums`, OKLCH/P3, слоистая материальность, SVG-иконография без эмодзи, CSS Motion 2026) с проверкой `Portfolio Fingerprint < 0.35` и фиксацией `Direction Lock` после `G4`.
- **DS-004 (UI Spec AST и 7-проходная валидация):** В Треке B ИИ SHALL сначала порождать `design.uispec.v1`, проверяемый по JSON Schema, реестру компонентов, глубине навигации (`<= 3`), вложенности карточек (`<= 2`), лимиту `1` primary CTA на зону, 15 состояниям, `Direction Lock` и политикам.
- **DS-005 (Математический замок T0 без округления + APCA):** Компилятор токенов MUST вычислять контраст по WCAG 2.2 (граница линеаризации sRGB `0.04045`) с проверкой порога **до округления** (`2.999 < 3.0` → `FAIL`), выполнять alpha-compositing для полупрозрачных слоёв, проверять обе стороны `focus-ring` и контролировать APCA `Lc` (`>= 75` основной текст, `>= 60` вторичный, `>= 45` крупный/UI-элементы).
- **DS-006 (Точная OKLCH-математика и компактный CSS):** `oklchToSrgb()` MUST выполнять полное sRGB gamma-кодирование (`<= 0.0031308 ? 12.92*v : 1.055*v^(1/2.4)-0.055`). `df-tokens.css` MUST NOT дублировать переменные-алиасы и MUST оставаться `<= 22 KiB raw`. Запись в `dist/` MUST выполняться атомарно (`temp -> replace`), а `--check` MUST NOT записывать файлы.
- **DS-007 (Motion, Плотность и Системные режимы):** Токены MUST экспортировать семантические `--df-motion-duration-*`, `--df-motion-ease-*` и масштаб `--df-density-scale` (`0.875 / 1 / 1.125`), а также правила `@media (prefers-reduced-motion: reduce)`, `@media (prefers-reduced-transparency: reduce)`, `@media (prefers-contrast: more)` и `@media (forced-colors: active)`.
- **DS-008 (Token Listing Format и SHA-256 манифест):** При каждой сборке токенов SHALL выпускаться плоский индекс `tokens.listing.json` и `tokens.manifest.json` с SHA-256 входов и выходов.
- **DS-009 (10 локалей и RTL по Правилу 15):** Система MUST поддерживать `ru`, `en`, `zh-Hans`, `hi`, `es`, `ar` (RTL), `fr`, `bn`, `pt-BR`, `de`, запрещать физические `left/right` в CSS, изолировать `<bdi>`/`dir="ltr"` и фиксировать `line-height >= 1.45` и `letter-spacing: 0` для `:lang(ar)`, `:lang(hi)`, `:lang(bn)`.
- **DS-010 (Двуязычная справка по Правилу 16):** Пользовательская документация UI-возможностей MUST поддерживаться на `ru` и `en`.
- **DS-011 (15 состояний и UX-копирайт):** Прикладные интерфейсы MUST покрывать 5 состояний контролов (`default`, `hover`, `active`, `focus-visible`, `disabled`) и 10 состояний данных (`loading`, `empty`, `error` RFC 9457, `partial`, `success`, `no-permission`, `offline`, `stale`, `optimistic`, `rate-limited`), соблюдая лимиты UX-копирайта (кнопка `<= 28` симв. «глагол + объект», без стоп-слов).
- **DS-012 (Anti-Slop `DS-SLOP-01..20` и честный exit code):** Линтер `validate.mjs` MUST ловить сырые hex, фиолетово-неоновые градиенты, эмодзи-иконки, lorem ipsum, фейковые метрики, `backdrop-filter` без fallback, `decor stacking`, `--df-primitive-*`/`--df-p-*` в прикладном коде, `transition: all`, обходы (`CustomButton`/`Modal2`/`eslint-disable`), физические CSS `left/right`, inline `style=` и **MUST завершаться с `exit 1`** при провале независимо от `--json` и `--score`.
- **DS-013 (Visual Evidence Receipt и Рубрика 0–4):** Визуальная проверка SHALL фиксироваться в `design.evidence.v1` (SHA, viewport, DPR, локаль, тема, `rights_status`). Оценка `design.audit.v1` использует шкалу 0–4 с **некомпенсируемыми блокерами** и пороги `Craft Score` (`C1 >= 75`, `C2 >= 85`, `C3 >= 90`).
- **DS-014 (Анти-зацикливание и независимый оценщик `CTRL-04 / CTRL-05`):** Исправление UI ограничено `max_retries = 2`; оценка визуального качества выполняется независимой моделью.
- **DS-015 (Граница MCP и Rollback Drill `AC-13`):** Инструмент `app_design_system_action` MUST иметь `additionalProperties: false`, явную декларацию «Не делает» и поддерживать безопасное отключение слоя дизайн-системы (`designSystem.enabled: false`) без поломки работы `DF Control Center`.
- **DS-016 (Бюджет бандла `DF Control Center`):** Добавка дизайн-системы к `control-center/dist/app.html` MUST NOT превышать `+120 KiB raw` и `+50 KiB gzip` относительно baseline `origin/main` (`8c8fe00`).
- **DS-017 (NDA & Supply-Chain `CTRL-01..03 / Правило 19`):** На проектах `strict-local-only` внешние VLM, внешние шрифтовые CDN и Figma MCP MUST быть заблокированы; код, промпты и ассеты доноров GitHub не копируются (provenance фиксируется в разделе 5).

---

## 4. Критерии приёмки (`AT-DS-01..AT-DS-12` для Фаз 0 + 0.5)

| ID | Проверка | Ожидаемый результат |
|---|---|---|
| `AT-DS-01` | Валидация 7 JSON-схем в `contracts/design.*.json` | Draft 2020-12, уникальные `$id`, `additionalProperties: false` |
| `AT-DS-02` | `node control-center/design-system/generate.mjs --check` | `exit 0`, 6 файлов в `dist/`, `df-tokens.css <= 22 KiB raw` |
| `AT-DS-03` | Unit-тест `oklchToSrgb()` | Совпадение с эталонным sRGB gamma (не линейный RGB) |
| `AT-DS-04` | Unit-тест порога контраста `2.999` при `min = 3.0` | `pass === false` (запрет округления до проверки) |
| `AT-DS-05` | Unit-тест `compositeOver()` и `apcaContrastLc()` | Корректное смешивание alpha и соответствие Lc по всем 3 темам |
| `AT-DS-06` | Unit-тест motion и density переменных в `df-tokens.css` | Присутствуют `--df-motion-duration-*`, `--df-motion-ease-*`, `--df-density-scale` |
| `AT-DS-07` | Негативные тесты `validate.mjs` (`--json` и `--score`) | `--df-p-*`, `margin-left`, `transition: all`, фиолетовый градиент, эмодзи → `exit 1` |
| `AT-DS-08` | Тест изоляции `src/ui/views/design-system-view.mjs` | 0 импортов `node:*` и `df-runner.mjs` |
| `AT-DS-09` | MCP-контракт `app_design_system_action` | Read-only subactions в `READ_ONLY_SUBACTIONS`; лишние поля → `INVALID_TOOL_ARGS` |
| `AT-DS-10` | Rollback Drill (`AC-13`) | `set_preferences({ enabled: false })` отключает слой DS и восстанавливает прежний UI без ошибок; возврат `enabled: true` проходит |
| `AT-DS-11` | Сборка `npm run build` в `control-center/` | `0` внешних CDN, есть CSP, дельта размера `<= +120 KiB raw` и `<= +50 KiB gzip` |
| `AT-DS-12` | Полный `npm test` в `control-center/` | Все существующие сьюты + `test/design-system.test.mjs` PASS |

---

## 5. Provenance доноров GitHub (Правило 19, снимок `2026-12-17`)

- `pbakaus/impeccable` (`id=1097346685`, `Apache-2.0`, `476a2f7f355f`) — идея Craft Verbs и `foundations-scan`.
- `nextlevelbuilder/ui-ux-pro-max-skill` (`id=1106996539`, `MIT`, `b8120d26abb9`) — идея оффлайн BM25-каталога стилей и палитр.
- `shadcn-ui/ui` (`id=585146387`, `MIT`, `a934a52d241f`) — идея Code-Ownership Registry, preflights и MCP без галлюцинаций.
- `terrazzoapp/terrazzo` (`id=429114153`, `MIT`, `f4418d2818c3`) и `style-dictionary/style-dictionary` (`id=75121110`, `Apache-2.0`, `539ed7f8f28d`) — идея `Token Listing Format` (`tokens.listing.json`) и кросс-платформенного DTCG-компилятора.
- `adobe/leonardo` (`id=216595188`, `Apache-2.0`, `eb6481da40df`) и `color-js/color.js` (`id=256891013`, `MIT`, `50cffdd9b433`) — идея контраст-управляемой палитры и OKLCH/P3/APCA-математики.
- `chakra-ui/zag` (`id=383777434`, `MIT`, `72e6b0d964ae`) и `mui/base-ui` (`id=762289766`, `MIT`, `7e8f36dde571`) — идея FSM-автоматов и CSS-first примитивов.
- `hashicorp/design-system` (`id=423604713`, `MPL-2.0`, `329ce151fb2c`) — идея `MCP catalog/tools/resources/prompts` и `codemods`.
- `penpot/penpot` (`id=48769241`, `MPL-2.0`, `35a489cd44c5`, встроенный `mcp/`) и `GLips/Figma-Context-MCP` (`id=931892749`, `MIT`, `c083d65c7e00`) — идея Dual Bridge (`strict-local-only` Penpot vs `public` Figma).
- `dequelabs/axe-core` (`id=37205440`, `MPL-2.0`, `2c38c3e16dc3`) и `csstools/stylelint-use-logical` (`id=150532997`, `CC0-1.0`, `8b87310967f6`) — идея `wcag22aa` и логического CSS-линтинга.
- *Отсеяны от прямого подключения по архивности/лицензии:* `penpot/penpot-mcp`, `primer/design`, `bennypowers/design-tokens-language-server` (archived / GPL-3.0), `evilmartians/design-lint`, `evilmartians/harmonizer` (`NONE` SPDX), `Myndex/apca-w3` (`NOASSERTION`).
