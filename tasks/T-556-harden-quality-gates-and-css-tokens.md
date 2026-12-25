# T-556 — Wave 1: Harden Quality Gates, Sealed Vault Oracle Filter, CSS Token Gate & High-Contrast Fix

- **Статус**: `done`
- **Ветка**: `task/T-556-harden-quality-gates-and-css-tokens`
- **Цель**: Убрать ложнозелёные дыры в гейтах качества, усилить AST-фильтр слабых оракулов Sealed Test Vault, исправить тему `high-contrast` и добавить проверку целостности CSS-токенов `--df-*`.

## Зона файлов

- `config/test-oracle-baseline.json`
- `scripts/verify-test-oracles.mjs`
- `scripts/verify-memory-kb-hygiene.mjs`
- `scripts/verify-diff-checkwash.mjs`
- `scripts/quality-gate.ps1`
- `orchestrator/src/verify/red-first-and-mutation.mjs`
- `orchestrator/test/review-oracle-and-merge-train.test.mjs`
- `orchestrator/test/audit-a3-wave-b-regressions.test.mjs`
- `control-center/src/ui/styles.css`
- `control-center/design-system/generate.mjs`
- `control-center/scripts/improvement-journal-cli.mjs`
- `control-center/test/improvement-journal-automation.test.mjs`
- `control-center/test/design-system.test.mjs`
- `control-center/test/control-center.test.mjs`
- `tests/df-e2e-blackbox-regressions.ps1`
- `tests/df-t486-backup-template-checks.ps1`
- `tests/df-t487-desk-workflow-mcp-checks.ps1`
- `tests/df-t490-design-system-checks.ps1`
- `tests/df-t491-sdd-handover-factory-kbi-checks.ps1`
- `tests/project-viewer-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-556-harden-quality-gates-and-css-tokens.md`
- `tasks/INDEX.md`

## Критерии приёмки

- [x] `verify-test-oracles.mjs` считает все совпадения на файл (`matchAll`), `ORACLE001` не освобождает весь файл по шапке, baseline снижен с 17 до 9.
- [x] `verify-memory-kb-hygiene.mjs --hygiene` вызывает реальный `scanCatalogContradictions` и завершается с кодом `1` при `expired`/битом/пустом каталоге или блокирующем противоречии.
- [x] `verify-diff-checkwash.mjs` блокирует `CHECKWASH-ASSERT-DROP` как `ERROR`, поддерживает кириллические пути (`-c core.quotepath=false`) и запускается в `--mode block` из `quality-gate.ps1`.
- [x] `improvement-journal-cli.mjs` `GATE_CMD_RE` перехватывает `df.ps1 gate`, все `verify-*` и `npm run ds:generate`.
- [x] `scanWeakTestsAst` отклоняет `TRUTHY_ONLY` и `NO_ASSERTION_BODY` (включая `assert.ok(x, 'msg')` и `test(name, {opts}, fn)`).
- [x] В `styles.css` исправлены неопределённые токены (`high-contrast` + `--df-type-caption`/`--df-text-xs`); `design-system/generate.mjs --check` проверяет ссылки `var(--df-*)`.
- [x] Все тесты (`control-center` 450/450, `orchestrator` 126/126, `desktop` 18/18), `ds:check`, `ds:audit` 10.0/10, `quality-gate.ps1 -BaseRef origin/main` и кросс-ревью `WorkBuddy hy4.1-flash` зелёные.
