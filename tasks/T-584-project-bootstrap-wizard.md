# T-584 — Project Bootstrap Wizard («Мастер создания проекта»)

- **Статус**: done
- **Ветка**: `task/T-584-project-bootstrap-wizard`
- **Спецификация**: [T-584-project-bootstrap-wizard.md](../spec/T-584-project-bootstrap-wizard.md)
- **Design DNA / UI Spec**:
  - `control-center/design-system/specs/project-bootstrap-wizard.dna.v1.json`
  - `control-center/design-system/specs/project-bootstrap-wizard.uispec.v1.json`
- **Цель**: Превратить экран создания проекта в профессиональный 6-шаговый мастер (режим существующей или родительской папки, Preflight + Low Mandatory Level + Toolchain, DisplayTitle + строгий транслитерируемый slug, адаптивное интервью, советник стека/рисков, 3 концепта Design Studio DNA, автогенерация `SPEC.md`/`ADR-0001`/задач/`design.uispec.v1`, Светофор готовности, Dry-Run дерево, черновики с редактцией секретов и карточка успешного старта).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/design-system/specs/project-bootstrap-wizard.dna.v1.json`
- `control-center/design-system/specs/project-bootstrap-wizard.uispec.v1.json`
- `control-center/design-system/uispec-validator.mjs`
- `control-center/package.json`
- `control-center/src/core/project-wizard-io.mjs`
- `control-center/src/core/project-wizard-logic.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/workspace-picker.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/create-project-view.mjs`
- `control-center/src/ui/views/create-project-wizard-steps.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/test/project-bootstrap-wizard.test.mjs`
- `spec/T-584-project-bootstrap-wizard.md`
- `tasks/INDEX.md`
- `tasks/T-584-project-bootstrap-wizard.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit` → `10.0/10 [PREMIUM]`
- `npm --prefix control-center run build`
- `npm --prefix control-center test`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-layer-boundaries.mjs && node scripts/verify-layer-boundaries.mjs --canary-permission`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
