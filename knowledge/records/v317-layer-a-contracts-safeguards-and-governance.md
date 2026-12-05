# Уроки Studio OS V3.17: контракты Слоя A, safeguards, SARIF L2 и governance-аналитика

- **Идентификатор:** v317-layer-a-contracts-safeguards-and-governance
- **Тип:** reference
- **Статус:** accepted
- **Дата:** 2026-12-05
- **Источник:** `release:1.0.0-v3.17` (`T-232`..`T-237`, PR `#219`..`#224`)

## 1. Контракты оркестрации Слоя A, пиннинг и no-App safeguards (`T-232`..`T-234`)

Релиз `1.0.0-v3.17` укрепил локальный Control Plane перед будущим переходом к `v2.0` (`ARBITER` / `Studio Dispatch` остаются `DRAFT / NOT READY` до прохождения ручного baseline-пилота `A0/A1` по `ADR-01`):

1. **Строгие контракты и `TaskPacket v3` (`StudioWorkflow.psm1`, `contracts/orch.*.v1.schema.json`):**
   - схемы `orch.task.v1`, `orch.result.v1`, `orch.evidence.v1`, `orch.review.v1` запрещают лишние свойства (`additionalProperties: false`) и self-review (`const: false`);
   - `Get-DfTaskPacket` блокирует доверенные и hook-пути (`deny_set`: `.claude/settings.local.json`, `.vscode/tasks.json`, `.githooks`, `.github/workflows`, `core.fsmonitor`, `.venv`), задаёт числовой конверт `A3` (только для внутренних задач по `ADR-02`), вычисляет `Get-DfReviewIndependenceScore` и формирует 3 шаблона ручного конвейера `-IncludeManualRelay` плюс карантин `AGENTS-HEADLESS.md`.
2. **Capability Registry, MCP Tool Pinning и `HIGH_TRUST_CHANGE` (`T-233`):**
   - `config/agent-capabilities.json` + `Resolve-DfAdapterRoute` реализуют fail-closed маршрутизацию (`SKIPPED -> NOT_ROUTABLE`);
   - `Get-McpToolCatalogPin` и `Test-McpToolCatalogPin` в `DfMcp.psm1` пресекают rug-pull дрейф описаний 30 MCP-инструментов по SHA-256;
   - `Test-DfHighTrustChange` (`ADR-03` no-App) и `Test-DfGateChecksAggregate` блокируют `skipped`/`neutral`/`NOT_COVERED` в обязательных проверках (в т.ч. через `ChecksJsonPath` в `verify-pr-merge-result.ps1`).
3. **Test-Oracle AST/Weak, Anti-Thrash, Red-First, SARIF L2 и ADR-02 S2-AUTO (`T-234`):**
   - `Invoke-DfTestOracleAudit` выполняет AST-разбор PowerShell (`ORACLE_PARSE_ERROR`) и выявляет слабые assertions (`ORACLE_WEAK_ASSERTION`), дополняясь `Test-DfAntiThrash` (`error_fingerprint` / `A->B->A`) и `Test-DfRedFirstEvidence` (`base_red -> fix_green -> merge_result_green`);
   - `ConvertTo-DfSarifReport` (`DepsAudit.psm1`, `df deps audit -SarifOutPath`) формирует SARIF 2.1.0 L2 без утечек путей хоста;
   - `Test-DfS2AutoBreaker` (встроенный в `Invoke-DfIntakeAudit`) разрешает `AUTO_PROCEED` без паузы только для чистого `Lite/C1`, а `New-DfContextBudgetManifest` (`orch.ctxpack.v1`, `df spec context-pack`) ведёт журнал `dropped[]` с запретом выбрасывать `rules`/`task` (`BLOCKED_CONTEXT`).

## 2. Контур заказчика, OAR-метрики, RTL Viewer и гигиена (`T-235`..`T-237`)

1. **Опциональный `-ClientContour`, `G7 != G9 != G10` и гигиена Windows-стеков (`T-235`):**
   - `df new -ClientContour` (`ADR-04`) генерирует `client/{SOW,offer,change-order,acceptance-act}.md` только при явном запросе, а `mise.toml` и `config/project-profiles.json` закрепляют `PYTHONDONTWRITEBYTECODE=1`, `GOWORK=off`, `DOTNET_CLI_TELEMETRY_OPTOUT=1` и `BLOCKED_ON_WINDOWS` для `iOS`;
   - `ProjectHandover.psm1` разделяет `G7 (Merge) != G9 (Release Authorization) != G10 (Customer Acceptance Act по точному archiveSha256)` и проверяет целостность свидетельств через `Test-DfDeliveryClaimsGuard` (`df handover -VerifyClaims`).
2. **Governance-аналитика и Viewer UI (`T-236`):**
   - `Get-ProjectGovernanceMetrics` в `ProjectForecast.psm1` (и KPI в `ProjectVelocity.psm1`) рассчитывает `OAR` (`<= 8 min` target / `> 20 min` alert), бейдж `CALIBRATING (n < 15)`, двусторонний коридор одобрений `60-85%` и `pass^k` Stop Rules;
   - `project-viewer.html` и `project-viewer.ps1` добавляют приоритеты Exception Queue + обоснование `why`, статус `Dry-Run / Preview` и явную bidi-изоляцию `dir="ltr"` в RTL-локали `ar` при 100% паритете `87` ключей × `10` локалей = `870` строк.
3. **Закрытие аудитных находок (`T-237`):**
   - созданы `config/capability-map.json` (уточнение `P1–P12` как `specification workflows`), `DF_ADMIN_ROOT_NOT_WORKTREE` guard в `df.ps1`, команда `df task index` (`tasks/INDEX.md`), документация локального индекса `.index/` и золотые фикстуры `tests/fixtures/spec-golden/`.

## 3. Практические уроки разработки PowerShell/Git/SDD из цикла `T-232..T-237`

- **`[string].TrimStart('./')` в PowerShell очищает набор символов, а не префикс:** выражение вроде `'.claude/settings.local.json'.TrimStart('./')` удаляет ведущую точку и превращает путь в `claude/...`; для снятия префикса `./` необходимо использовать регулярное выражение `$path -replace '^\./', ''`.
- **Self-scan тестов в `Invoke-DfTestOracleAudit`:** при добавлении негативных фикстур внутри самих `.ps1` файлов в `tests/` (например, строк слабых assertions) литерал необходимо собирать динамически (конкатенацией строк), чтобы статический аудит `df gate -Oracle` по каталогу `tests/` не срабатывал ложноположительно.
- **Канонический SDD-формат спеки в `SpecEngine.psm1`:** требования требуют заголовка `### FR-NNN — Title`, приоритета MoSCoW (`Must|Should|Could|Wont`) или `P0..P3` (модальный глагол `Shall` в поле `Priority` вызывает `SPEC_INVALID_PRIORITY`) и структурированного `N/A (reason: ...)`.
- **Публикация PR при переносимых `pre-push` хуках:** для non-interactive HTTPS push необходим `gh auth setup-git --hostname github.com`, а команда должна указывать имя ветки напрямую (`git push -u origin $branch`), так как `.githooks/pre-push` отвергает push с `local_ref=HEAD`.
