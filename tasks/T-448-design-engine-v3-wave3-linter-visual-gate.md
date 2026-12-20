# T-448 — DF Design Engine v3.0 Wave 3: Anti-Slop Linter v2 (`DS-SLOP-01..35` + `--fix`), Runtime Visual Gate & Quality-Gate Wiring

Статус: merged

## Зона файлов

- `tasks/T-448-design-engine-v3-wave3-linter-visual-gate.md`
- `tasks/INDEX.md`
- `control-center/design-system/rules-slop.mjs`
- `control-center/design-system/codemods.mjs`
- `control-center/design-system/validate.mjs`
- `control-center/design-system/visual-gate.mjs`
- `control-center/test/design-system.test.mjs`
- `scripts/lib/DesignEngine.psm1`
- `scripts/df.ps1`
- `scripts/quality-gate.ps1`
- `tests/df-design-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- Создан `rules-slop.mjs` со всеми 35 правилами `DS-SLOP-01..35` + `DS-A11Y-01`, `DS-A11Y-02`, `DS-WARN-02` (закрыты все 8 пропусков `03, 04, 05, 07, 12, 13, 14, 15` и добавлены структурные TSX/Tailwind/a11y/security правила `21..35`).
- В `buildAuditV1Report()` реализована независимая 8-осевая рубрика `rubric_0_4` (каждая ось считается по своей группе правил, без дублирования `base4`), строго соответствующая `contracts/design.audit.v1.schema.json`.
- Создан `codemods.mjs` и добавлен режим `--fix` (`--dry-run`, атомарная запись LF, идемпотентность, запрет symlink и generated token files) для безопасного авто-исправления `DS-SLOP-10`, `DS-SLOP-19`, `DS-SLOP-01`.
- Создан `visual-gate.mjs` без жёсткой зависимости от Playwright: честный `NOT_COVERED` при отсутствии браузера (exit 2 с `--require-browser`), режим `--fixture` (`fixture_test`), режим браузера / `browserFactory` (`browser_screenshot`) с проверкой overflow, touch targets, `focus-visible` и опционального `axe-core`, а также строгой валидацией `contracts/design.evidence.v1.schema.json`.
- Подключены CLI-подкоманды `df design fix` и `df design visual-gate` (общее число top-level команд осталось `22`), добавлен обязательный шаг `design-engine-self-gate` в `scripts/quality-gate.ps1`.
- `design-system-view.mjs`, секция DS в `styles.css` (`10/10`, `0` findings) и все 28 шаблонов `registry-templates.mjs` проходят с `0` блокеров; добавлены unit- и regression-тесты.
