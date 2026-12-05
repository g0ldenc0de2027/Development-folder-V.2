# T-240 — Add Lite negative risk-trigger fixture to tests/fixtures/spec-golden

Статус: done
RiskProfile: Lite

## Зона файлов

- `tasks/T-240-spec-golden-lite-negative-fixture.md`
- `tasks/INDEX.md`
- `tests/fixtures/spec-golden/lite-negative-risk-trigger.md`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- Добавлена негативная фикстура `tests/fixtures/spec-golden/lite-negative-risk-trigger.md` (LF UTF-8 no-BOM, без путей хоста, email и секретов) для проверки `Lite / C1` ADR-02 S2-AUTO breaker на триггерах `auth` и `pii`, а также строгого линта `Invoke-DfSpecLint -Strict`.
- В `tests/df-docs-and-gc-regressions.ps1` добавлены ассерты, проверяющие что `Test-DfS2AutoBreaker -RiskProfile 'Lite' -Tier 'C1'` блокирует `autoProceed` (`STOP_ASSUMPTION_CARD`, `triggeredRiskFlags` содержит `auth` и `pii`) и `Invoke-DfSpecLint -RiskProfile 'Lite' -Strict` возвращает `fail` (`errorCount >= 1`), без изменения ядра `SpecEngine.psm1`.
- Обновлён `tasks/INDEX.md`, пройдены `df gate -Quick`, `df gate -Oracle`, `df gate -AgenticSbom`, `df pr safeguards`, серия `pass^3` на `tests/df-docs-and-gc-regressions.ps1` и независимая `A1` `finalAcceptance`-проверка.
