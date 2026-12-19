# T-435 — Fix Dependabot merge identity check and Wave 10 monolith decomposition

Статус: merged

## Зона файлов

- `tasks/T-435-dependabot-merge-and-wave10-monoliths.md`
- `tasks/INDEX.md`
- `scripts/github/merge-reviewed-pr.ps1`
- `tests/github-merge-regressions.ps1`
- `control-center/src/core/todo-store.mjs`
- `control-center/src/core/todo-exporters.mjs`
- `scripts/project-viewer.ps1`
- `scripts/lib/ViewerStudioStatus.psm1`
- `control-center/src/core/adapters/ide-providers.mjs`
- `control-center/src/core/adapters/ide-cursor.mjs`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/ProjectFactoryTemplates.ps1`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/views/operations-telemetry-panels.mjs`
- `config/architecture-budget.json`
- `tests/df-architecture-checks.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/project-cbr-fx-regressions.ps1`

## Приёмка

- `scripts/github/merge-reviewed-pr.ps1` запрашивает `headRefName,author` и допускает `49699333+dependabot[bot]@users.noreply.github.com` строго для PR с ветки `dependabot/(github_actions|npm_and_yarn)/*` от `dependabot[bot]` / `app/dependabot`. В `tests/github-merge-regressions.ps1` добавлены позитивная и негативная (spoof) проверки.
- Пять монолитов Волны 10 выведены строго ниже `1500` LOC и удалены из `monolithRatchetMaxLines` (`16 → 11` храповиков):
  - `control-center/src/core/todo-store.mjs` (`1565 → 1480` LOC) → `control-center/src/core/todo-exporters.mjs` (`95` LOC).
  - `scripts/project-viewer.ps1` (`1624 → 1380` LOC) → `scripts/lib/ViewerStudioStatus.psm1` (`253` LOC, `Import-Module` для сохранения AST-гарантии `project-viewer-regressions.ps1`).
  - `control-center/src/core/adapters/ide-providers.mjs` (`1688 → 1379` LOC) → `control-center/src/core/adapters/ide-cursor.mjs` (`318` LOC, re-export `discoverCursorCatalog`).
  - `scripts/lib/ProjectFactory.psm1` (`1776 → 1276` LOC) → `scripts/lib/ProjectFactoryTemplates.ps1` (`519` LOC, добавлен в `$inputs` и `$sourceInputs`).
  - `control-center/src/ui/views/operations-views.mjs` (`1791 → 1393` LOC) → `control-center/src/ui/views/operations-telemetry-panels.mjs` (`421` LOC, re-export 3 panel-функций).
- `tests/df-architecture-checks.ps1` обновлён на `ratchetCount -eq 11` и дополнен проверками Волны 10.
- `tests/project-cbr-fx-regressions.ps1` копирует `ViewerStudioStatus.psm1` в тестовую песочницу.
