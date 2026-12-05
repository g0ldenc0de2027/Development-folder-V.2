# T-247 — Сквозное доказательство SpecConverge, Oracle (Dart/NOT_COVERED), структурный OpenAPI и signed gate (DF-06, DF-17, DF-18, DF-22)

Статус: in_progress

## Зона файлов

- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/StudioWorkflow.psm1`
- `tests/df-spec-checks.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tasks/T-247-spec-converge-oracle-contract-and-gates.md`

## Приёмка

- DF-06: Invoke-DfSpecConverge в SpecEngine.psm1 проверяет существование файла теста на диске (test_id -> реальный файл теста, исключая фиктивные/пустые пути), валидность непустых ev_id/ev_sha (маркеры PENDING/NOT_RUN дают диагностический pending/fail и никогда не дают status='pass'), и переводит partial/stale в fail при P0/strict. Совместимо с df-factory-regressions (незаполненный Full scaffold не возвращает 'pass').
- DF-22: Get-DfLifecycleStatus в SpecEngine.psm1 разделяет transitionEligible (граф допустимых переходов) и authorized (требуется действующее подписанное решение humanOverrides с привязкой к роли owner/release-authority, текущему snapshot/commit SHA и неистёкшим expiresAt для human gates G4/G9/G10; присутствие неполного/неподписанного/чужого override не авторизует переход).
- DF-18: Invoke-DfContractAudit в SpecEngine.psm1 заменяет хрупкий строковый regex по 4-пробельным отступам структурным разбором YAML/OpenAPI 3.x (поддержка 2- и 4-пробельных отступов, flow mappings и вложенных $ref внутри #/components/schemas|responses и RFC 9457 ProblemDetails).
- DF-17: Invoke-DfTestOracleAudit в StudioWorkflow.psm1 расширяет $testExtensions на .dart (*test.dart / test/*.dart) и discovery по профилям (tests, test, cmd, src); отдаёт явные discoveredTestFiles и skippedPatterns; при 0 найденных тестов возвращает status='NOT_COVERED' (НЕ 'PASS'!), и явно разделяет heuristicStaticCount vs runtimeExecutedCount.
- TDD: Добавлены позитивные/негативные регрессии в tests/df-spec-checks.ps1 и tests/df-workflow-checks.ps1; карточка tasks/T-247-spec-converge-oracle-contract-and-gates.md без путей хоста.

## Контракт реализации

- SpecConverge сверяет непустой файл теста и evidence с точным Git SHA. Для P0 и при вызове функции с `-Strict` неполный результат блокирует допуск.
- Lifecycle возвращает `transitionEligible` для графа и `authorized` для решения. Устаревшее поле `transitionAllowed` отражает `authorized`. Вызывающая сторона передаёт доверенные публичные ключи PEM по ролям через `-TrustedApprovalKeys`. Ключи из проверяемого JSON не используются. Подпись ECDSA P-256/SHA-256 в `signatureBase64` покрывает UTF-8 JSON без пробелов с полями в порядке `id`, `gate`, `reason`, `approvedBy`, `role`, `fromState`, `targetState`, `commitSha`, `expiresAt`. До подключения доверенных ключей CLI и MCP блокируют человеческие гейты.
- Oracle сообщает найденные файлы, маркеры пропуска и число файлов, проверенных статически. Число выполненных тестов равно нулю.
- Интеграционные тесты `tests/df-factory-regressions.ps1` и `tests/df-mcp-regressions.ps1` согласованы с fail-closed семантикой DF-06 (`EVIDENCE_PENDING -> partial`), DF-17 (`NOT_COVERED` при 0 тестах) и DF-22 (`transitionEligible=true, authorized=false` без подписанного override).

## TaskPacket

- req_id: DF-06, DF-17, DF-18, DF-22
- risk_profile: Full
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY
