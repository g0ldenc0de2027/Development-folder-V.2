# T-437 — Wave 11: drop SpecEngine, TemplateFeedback, telemetry-collector, and ProjectHandover below 1500 LOC

Статус: merged

## Зона файлов

- `tasks/T-437-wave11-monolith-decomposition.md`
- `tasks/INDEX.md`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/SpecIntakeContract.ps1`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/lib/TemplateInbox.ps1`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/telemetry-providers-ide.mjs`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/HandoverCleanRoom.ps1`
- `config/architecture-budget.json`
- `tests/df-architecture-checks.ps1`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- Четыре монолита Волны 11 выведены строго ниже `1500` LOC и удалены из `monolithRatchetMaxLines` (`11 → 7` храповиков):
  - `scripts/lib/SpecEngine.psm1` (`1816 → 1288` LOC) → `scripts/lib/SpecIntakeContract.ps1` (`533` LOC).
  - `scripts/lib/TemplateFeedback.psm1` (`1856 → 1440` LOC) → `scripts/lib/TemplateInbox.ps1` (`421` LOC).
  - `control-center/src/core/telemetry-collector.mjs` (`1951 → 1469` LOC) → `control-center/src/core/telemetry-providers-ide.mjs` (`516` LOC, `createIdeTelemetryCollectors`).
  - `scripts/lib/ProjectHandover.psm1` (`2000 → 1412` LOC) → `scripts/lib/HandoverCleanRoom.ps1` (`593` LOC).
- В `tests/df-architecture-checks.ps1` обновлено `ratchetCount -eq 7` и добавлены проверки Волны 11.
- В `tests/df-docs-and-gc-regressions.ps1` убран остаточный `$LASTEXITCODE = 1` в конце скрипта.
