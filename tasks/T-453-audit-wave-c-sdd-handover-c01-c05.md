# T-453 — Audit A3 Remediation Wave C: SDD, Intake, Evidence & Client Handover (`C01`–`C05`)

Статус: in_progress

## Зона файлов

- `tasks/T-453-audit-wave-c-sdd-handover-c01-c05.md`
- `tasks/INDEX.md`
- `scripts/lib/HandoverGuards.ps1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/SpecIntakeContract.ps1`
- `scripts/lib/HandoverDocuments.ps1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `tests/df-handover-regressions.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-mcp-regressions.ps1`

## Приёмка

- **C01 (P1):** `Test-DfDeliveryClaimsGuard` отклоняет пустой `{}` манифест политики (`CLAIMS_POLICY_MANIFEST_EMPTY`), требует непустой `requiredCheckIds` (или явное исключение с `waiverReason`), требует `expectedCommitSha` в `-ClientContour`, ловит конфликт между флагами решения (`ReleaseAuthorizedG9` / `CustomerAcceptedG10`) и подписанными артефактами (`CLAIMS_G9_DECISION_CONFLICT` / `CLAIMS_G10_DECISION_CONFLICT`), и связывает `releaseEligible` / `customerAccepted` с обоими флагами и подписями.
- **C02 (P1):** `Invoke-DfSpecConverge` запрещает одному плоскому отчёту закрывать несколько строк трассировки (`EVIDENCE_SHARED_REPORT_WITHOUT_ENTRIES`), поддерживает пакетные отчёты (`results`/`entries`/`tests`) с точным совпадением `req_id` + канонического `test_id` + `test_sha256`, и проверяет `req_id` / `test_id` в одиночных отчётах.
- **C03 (P1):** `Invoke-DfIntakeAudit` выводит обязательные категории ловушек `B01–B12` (`Standard`/`Full`) из профиля, отклоняет дубликаты ID, пустой `questions.md` (`INTAKE_QUESTIONS_EMPTY`), заглушки ответов `Pending`/`TBD` (`INTAKE_PLACEHOLDER_ANSWER`), и `N/A` без причины (`INTAKE_NA_REASON_MISSING`).
- **C04 (P1):** `New-DfUatScript` формирует UAT и Акт приёмки из единой модели `Parse-SpecRequirements` (`SpecEngine.psm1`), сохраняя все теги в мульти-теговых сценариях (`@FR-001 @FR-002`) и все валидные префиксы ID (`FR|US|NFR|SR|DR|CR|REQ|IR|UI-\d+`), исключая исторические `Supersedes`.
- **C05 (P2):** Единый источник описания этапов `Get-DfFactoryGateModel` в `ProjectFactory.psm1` согласует `CONTRIBUTING.md`, `AGENTS.md`, `client/SOW.md`, `client/acceptance-act.md` и `plan/lifecycle-state.json` для клиентского (`G4/G7/G9/G10`) и внутреннего (`G4/G7/G6`) профилей.
