# T-601 — Migrate `control-center/src/ui/styles.css` to Semantic `--df-*` Tokens & Enforce in `ds:audit`

- **Статус**: in_progress
- **Ветка**: `task/T-601-styles-css-design-system-audit`
- **Цель**: Полностью закрыть `DF-A3-15` / `IMP-0292`: перевести legacy `control-center/src/ui/styles.css` на семантические токены `--df-*` (0 raw hex/rgba, 0 `--df-p-*` утечек), выровнять типографику (`--df-type-*-size`), сетку отступов `4px`, шкалу `z-index` (`100/400/500/600`), `min-block-size: 100dvh`, тени (`var(--df-c-dialog-shadow)`), проверить корректность тёмной/светлой темы (`.backdrop`, `table.cc-table th`, `.toast`), включить `src/ui/styles.css` в `scripts["ds:audit"]` с результатом **`10.0/10 [PREMIUM] (blockers: 0, findings: 0)`** и усилить регрессионный тест `t600-ui-parity-guards.test.mjs`.

## Зона файлов

- `control-center/package.json`
- `control-center/src/ui/styles.css`
- `control-center/test/t600-ui-parity-guards.test.mjs`
- `tasks/T-601-styles-css-design-system-audit.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build`
- `node --test --test-timeout=60000 control-center/test/t600-ui-parity-guards.test.mjs control-center/test/design-system.test.mjs control-center/test/dual-mode-ui.test.mjs control-center/test/todo-planner.test.mjs control-center/test/improvement-journal.test.mjs control-center/test/desktop-cc-parity.test.mjs control-center/test/architecture-guards.test.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json`
- `git diff --check` and `git ls-files --eol`
