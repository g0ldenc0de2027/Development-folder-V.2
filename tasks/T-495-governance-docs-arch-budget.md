# T-495 — Fix broken T-424..T-430 links, sync docs/counters/CHANGELOG/rules-coverage, close merged T-451..T-459 cards & INDEX, expand architecture budget, remove personal path from providers catalog (G02, G03, GOV-01, GOV-02, ARCH-P2-1, WB-03)

Статус: done

## Зона файлов

- `control-center/providers-catalog.json`
- `control-center/src/core/adapters/ide-providers.mjs`
- `control-center/test/control-center.test.mjs`
- `config/architecture-budget.json`
- `tests/df-architecture-checks.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-t495-governance-checks.ps1`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `CHANGELOG.md`
- `docs/rules-coverage.md`
- `tasks/INDEX.md`
- `tasks/T-495-governance-docs-arch-budget.md`
- `tasks/T-424-wave6-monolith-decomposition-and-release-v323.md`
- `tasks/T-425-wave7-monolith-decomposition-desk-handover-ui.md`
- `tasks/T-426-fix-control-center-installer-ds-generate.md`
- `tasks/T-427-fix-control-center-installer-standalone-ds-tests.md`
- `tasks/T-428-fix-control-center-installer-stop-running-server.md`
- `tasks/T-429-fix-control-center-installer-strictmode-count.md`
- `tasks/T-430-ci-lpt-parallel-t314-v2-readiness.md`
- `tasks/T-451-audit-wave-b-template-upgrade-arbiter-o01-o08.md`
- `tasks/T-452-local-ci.md`
- `tasks/T-453-audit-wave-c-sdd-handover-c01-c05.md`
- `tasks/T-454-audit-wave-d-desktop-readiness-kb-d01-k04.md`
- `tasks/T-455-ds-linter-autofix-rubric.md`
- `tasks/T-456-local-ci-dispatch.md`
- `tasks/T-457-ci-factory.md`
- `tasks/T-458-offline-runners.md`
- `tasks/T-459-local-ci-studio.md`

## Приёмка

- WB-03: удалён личный абсолютный путь пользователя из `control-center/providers-catalog.json`; `zcode` wrapper резолвится относительно `import.meta.url` (либо валидированного `DF_ZCODE_CLI_PATH`).
- G02: исправлены все 17 битых относительных ссылок в `tasks/T-424..T-430`; добавлена автоматическая проверка относительных ссылок в `tests/df-docs-and-gc-regressions.ps1` / `tests/df-t495-governance-checks.ps1`.
- G03: синхронизированы счётчики (`41 MCP`, `32 KB`, `22 CLI`, `9 profiles`) и статусы `T-452..T-459` в `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`, `docs/rules-coverage.md`; добавлены записи `CHANGELOG.md` для PR `#398–#407`.
- GOV-01: закрыты в `done` слитые карточки `tasks/T-451..T-459` (включая `T-452` с дефисным `in-progress`), пересобран `tasks/INDEX.md`, подтверждён `df task audit` `staleCount = 0`.
- GOV-02: проверка детерминированной свежести `design-system` (`ds:check`) и паритета реестра `config/studio-registry.json` подключена в `tests/df-t495-governance-checks.ps1` (вызывается из `tests/df-docs-and-gc-regressions.ps1`).
- ARCH-P2-1: `desktop/src` и `control-center/design-system` добавлены в `scanRoots` файла `config/architecture-budget.json`; добавлены проверки в `tests/df-architecture-checks.ps1`.
- Проверки: `control-center` (`ds:check`, `build`, `npm test`), `tests/df-architecture-checks.ps1`, `tests/df-docs-and-gc-regressions.ps1` (вкл. `df-t495-governance-checks.ps1`), LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
