# T-176 — V3 Phase 4B: 18-theme WCAG AA Studio UI, RU/EN i18n and df deps audit

Статус: in_progress

## Зона файлов

- `tasks/T-176-v3-ui-themes-i18n-and-deps-audit.md`
- `scripts/project-viewer.html`
- `scripts/lib/DepsAudit.psm1`
- `scripts/df.ps1`
- `tests/project-viewer-ui-regressions.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-cli-regressions.ps1`

## Приёмка

- `scripts/project-viewer.html` реализует 18 комбинаций темы и палитры через CSS Design Tokens (`light`/`dark`/`system` × 9 акцентов `blue..teal`) с контрастом >= 4.5:1 (WCAG 2.2 AA), `@media (prefers-reduced-motion: reduce)`, строгим CSP без inline `style=`/`onclick=`, автообновлением (`Выкл / 30 с / 60 с`) с паузой при скрытой вкладке и словарём RU/EN (`SUPPORTED_LOCALES` для всех 10 кодов из Правила 15, включая `ar` `rtl`).
- `scripts/lib/DepsAudit.psm1` (`Invoke-DfDepsAudit`) и команда `df deps audit` проверяют карантин зависимостей (`.npmrc` `minimum-release-age >= 10080`, `save-exact=true`), наличие lockfiles, закрепление версий по 5 стековым профилям и не-root / без `:latest` правила Dockerfile с fail-closed валидацией путей.
- Все 10 наборов регрессий (`project-viewer-ui`, `project-viewer`, `df-deps`, `df-cli`, `df-handover`, `df-backup`, `df-mcp`, `df-factory`, `kb2`, `quality-gate`) проходят с кодом `0`.
