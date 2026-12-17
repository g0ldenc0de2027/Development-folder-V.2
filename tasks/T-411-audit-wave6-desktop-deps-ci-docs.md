# T-411 — Audit Wave 6: Desktop Installer, .npmrc / DepsAudit, CI Workflows & Docs P1/P2 (I04, NEW-03..NEW-06, G02, G07, G09)

Статус: merged

## Зона файлов

- `tasks/T-411-audit-wave6-desktop-deps-ci-docs.md`
- `tasks/T-410-audit-wave5-kb-viewer-backup-spec.md`
- `tasks/T-409-audit-wave4-arbiter-cc-p1.md`
- `tasks/T-408-audit-p0-safety-atomicity.md`
- `tasks/T-407-fix-configure-local-and-kb-test-env.md`
- `tasks/T-405-design-system-phase0-and-core.md`
- `tasks/T-404-operator-desk-phase1-cli.md`
- `tasks/INDEX.md`
- `scripts/build-desktop-installer.ps1`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `control-center/.npmrc`
- `desktop/.npmrc`
- `orchestrator/.npmrc`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `.github/workflows/github-rules-drift.yml`
- `.github/workflows/quality-gate.yml`
- `control-center/README.md`
- `tests/desktop-installer-checks.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `I04`: `scripts/build-desktop-installer.ps1` упаковывает `src/main.mjs` (в соответствии с `desktop/package.json` `"start"` / `"check"`) и `ui/app.html` при наличии, чтобы `npm run check` в распакованном архиве завершался exit 0, а `df-studio-desktop.cmd` передавал `ui/app.html` через `DF_DESKTOP_UI_BUNDLE`.
- `NEW-03`: публикация ZIP/EXE/SHA256SUMS/installer-manifest выполняется через `.publish-stage-*` с проверкой SHA-256 до переключения и rollback при ошибке без порчи прежнего комплекта.
- `NEW-04`: `iexpress.exe` `.sed` использует только чистую ASCII-директорию при не-ASCII пути сборки или публикации.
- `NEW-05`: для каждой версии выпускаются версионированные `df-studio-desktop-<Version>-SHA256SUMS.txt` и `df-studio-desktop-<Version>-manifest.json`, сохраняющие независимую проверку при двух версиях в одном `OutDir`.
- `NEW-06`: `.github/workflows/github-rules-drift.yml` использует `./scripts/github/download-ci-powershell.ps1` вместо прямого `Invoke-WebRequest`.
- `G02`: `control-center/.npmrc`, `desktop/.npmrc` и `orchestrator/.npmrc` используют `min-release-age=7` для npm 12 (устраняя предупреждение `Unknown project config "minimum-release-age"`), `DepsAudit.psm1` различает lockfile-контракты npm (`min-release-age >= 7`) и pnpm (`minimum-release-age >= 10080`), а `ProjectFactory.psm1` явно фиксирует контракт pnpm.
- `G07`: `control-center/README.md` отражает актуальные требования (`Node >= 22.13.0`, разделение MCP stdio в `control-center` и HTTP-моста в `desktop/src/main.mjs`, 15 модулей / 16 представлений).
- `G09`: `.github/workflows/quality-gate.yml` убирает дублирующие шаги повторного прогона `orchestrator`/`desktop` и гарантирует независимую видимость результата `control-center`.
- Целевые наборы (`desktop-installer-checks.ps1`, `df-deps-regressions.ps1`, `df-factory-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `quality-gate-regressions.ps1`, `desktop npm test`, `actionlint`) и полный `quality-gate.ps1` проходят со статусом PASS.
