# T-490 — Harden Design Engine codemods, linter, study, templates, targets, color-math, FSM, UISpec, and visual gate (DS-02..05, DS-P2-1..6)

Статус: done

## Зона файлов

- `control-center/design-system/codemods.mjs`
- `control-center/design-system/rules-slop.mjs`
- `control-center/design-system/study.mjs`
- `control-center/design-system/registry-templates.mjs`
- `control-center/design-system/targets.mjs`
- `control-center/design-system/color-math.mjs`
- `control-center/design-system/fsm.mjs`
- `control-center/design-system/uispec-validator.mjs`
- `control-center/design-system/visual-gate.mjs`
- `control-center/src/modules/design-system.mjs`
- `scripts/lib/DesignEngine.psm1`
- `control-center/test/audit-t490.test.mjs`
- `tests/df-t490-design-system-checks.ps1`
- `tests/df-design-regressions.ps1`
- `tasks/T-490-design-system-hardening.md`

## Приёмка

- DS-02: `codemods.mjs` не переписывает `#hex` в селекторах (`:has(#fff)`), строках (`content: "#FFFFFF"`), `url(...)` или комментариях; не дублирует `!important` в `transition: all ... !important`; идемпотентен; проверяет всю цепочку родителей на symlink/reparse и удержание в `allowedRoot`. `Invoke-DfDesignFix` отклоняет `..` выход за пределы `$ProjectRoot` и symlink/reparse. `lint_snippet` и `fix_snippet` используют единую детекцию `.html`/`.css`.
- DS-03: линейное сканирование `DS-SLOP-23` и `DS-SLOP-24` без кубического ReDoS (480+ повторений < 100 мс).
- DS-04: `studyPath` на пустом каталоге возвращает `NOT_COVERED` (`score: null`), а на каталоге с файлами анализирует каждый файл с его реальным расширением и агрегирует реальные находки вместо фиктивных `10/10 PREMIUM`.
- DS-05: все 28 `.ts` шаблонов из `registry-templates.mjs` проходят строгую проверку TypeScript без `TS2367`.
- DS-P2-1: `bidi-safe` работает и для предыдущей строки, и inline; детектируются `rgb()`/`rgba()`/`hsl()`/`hsla()`; `#add-btn` в селекторах не даёт ложного BLOCKER; rubric fallback без `NaN`/неинициализированных значений.
- DS-P2-2: `targets.mjs` корректно конвертирует `oklch()` и 8-hex `#RRGGBBAA` (без порчи в `#000000`), убирает trailing comma в SwiftUI (`<= 6.0`) и корректно сохраняет 4-ю+ custom тему вне `light-dark()`.
- DS-P2-3: `color-math.mjs` отклоняет `NaN`/`Infinity` (`RangeError`/`TypeError`), не производит `#NAN0000` и не зависает; RGB строго clamped в `[0..255]`.
- DS-P2-4: `fsm.mjs` сбрасывает/ограничивает `highlightedIndex` при изменении/сужении/опустошении списка `options`.
- DS-P2-5: `uispec-validator.mjs` отклоняет `NaN`/неконечные числа и `rights_status: 'restricted'` как `blocker`.
- DS-P2-6: `visual-gate.mjs` учитывает `focusInfo` при вычислении `cellPass`.
- Проверка: `control-center` (`npm run ds:check`, `npm run build`, `npm test` вкл. `audit-t490.test.mjs`), `tests/df-design-regressions.ps1` (вкл. `tests/df-t490-design-system-checks.ps1`), LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
