# T-434 — Wave 9: decompose TemplateFeedback, SpecEngine, OperatorDesk, and ProjectHandover

Статус: merged

## Зона файлов

- `tasks/T-434-wave9-monolith-decomposition.md`
- `tasks/INDEX.md`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/lib/TemplateUpgrade.ps1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/SpecScaffold.ps1`
- `scripts/lib/OperatorDesk.psm1`
- `scripts/lib/OperatorDeskLifecycle.ps1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/HandoverGuards.ps1`
- `config/architecture-budget.json`
- `tests/df-architecture-checks.ps1`

## Приёмка

- Из `scripts/lib/TemplateFeedback.psm1` (`2310 → 1856` LOC) выделены обновления/план/установка/откат в [scripts/lib/TemplateUpgrade.ps1](../scripts/lib/TemplateUpgrade.ps1) (`457` LOC); потолок `2390 → 1935`.
- Из `scripts/lib/SpecEngine.psm1` (`2309 → 1816` LOC) выделены Gherkin scaffold / S2 auto-breaker / context budget manifest в [scripts/lib/SpecScaffold.ps1](../scripts/lib/SpecScaffold.ps1) (`496` LOC); потолок `2390 → 1895`.
- Из `scripts/lib/OperatorDesk.psm1` (`2683 → 2267` LOC) выделены git export / TTL purge / desk status в [scripts/lib/OperatorDeskLifecycle.ps1](../scripts/lib/OperatorDeskLifecycle.ps1) (`419` LOC); потолок `2765 → 2345`.
- Из `scripts/lib/ProjectHandover.psm1` (`2578 → 2000` LOC) выделены signed approvals / claims guard / smoke verify / 4-way split / decommissioning в [scripts/lib/HandoverGuards.ps1](../scripts/lib/HandoverGuards.ps1) (`581` LOC); потолок `2660 → 2080`.
- В `tests/df-architecture-checks.ps1` добавлены проверки Волны 9. Все целевые тесты и `quality-gate.ps1` проходят.
