# T-585 — Guard design-system CLI entrypoints for esbuild Desktop bundle

- **Статус**: done
- **Ветка**: `task/T-585-fix-design-system-cli-bundle-entrypoints`
- **Цель**: Устранить P0-краш запуска установленного `DF Studio Desktop` (`GENERATE_FAILED: ENOENT: src\tokens\df.tokens.json`), возникший после слияния `T-583` и `T-584`, когда `esbuild` заинлайнил CLI-модули `control-center/design-system/*.mjs` в единый бандл `desktop/src/main.mjs`, из-за чего их проверки `process.argv[1] === fileURLToPath(import.meta.url)` срабатывали при старте Desktop.

## Зона файлов

- `control-center/design-system/dna-compiler.mjs`
- `control-center/design-system/generate.mjs`
- `control-center/design-system/icons.mjs`
- `control-center/design-system/registry-templates.mjs`
- `control-center/design-system/study.mjs`
- `control-center/design-system/synthesizer.mjs`
- `control-center/design-system/uispec-validator.mjs`
- `control-center/design-system/validate.mjs`
- `control-center/design-system/variables-importer.mjs`
- `control-center/design-system/visual-gate.mjs`
- `control-center/test/design-system.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-585-fix-design-system-cli-bundle-entrypoints.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit` → `10.0/10 [PREMIUM] (blockers: 0)`
- `npm --prefix control-center test`
- `npm --prefix desktop test`
- `pwsh -NoProfile -File tests/desktop-installer-checks.ps1` → `BUNDLED_DESKTOP_BOOT=PASS`
- Live E2E smoke на установленном `DF-Studio-Desktop` (`GET /`, `/token-watch`, `/api/health`, `/api/diagnostics`, `app_get_dashboard` cold/warm, `app_cache_engine_action`)
