# Руководство пользователя Development Folder V3 (Studio OS)

Полная справочная инструкция (RU) по Правилу 16 для единого CLI `df`, локального Control Plane `df-mcp`, фабрики проектов `df new`, клиентской сдачи `df handover`, верифицированных бэкапов `df backup`, аудита цепочки поставок `df deps audit` и панели мониторинга `project-viewer`.

## 1. Установка

- **Поддерживаемый хост:** Windows 11 x64 (`26H2` build `26300`, `ge_release`) согласно `config/runtime-support.json`.
- **Обязательное ПО:** `PowerShell 7.6 LTS` (`>= 7.6.10`), `Git for Windows`, `GitHub CLI (gh)`. Внешние аудит-утилиты (`actionlint`, `gitleaks`) проверяются по SHA-256 через `config/security/tools.json`. Для `control-center/`, `orchestrator/` и `desktop/` требуется `Node.js >= 22.13.0` (рекомендован `24.x`) и `npm >= 10.0.0`.
- **Системная БД для БЗ 2.0:** встроенная Windows DLL `winsqlite3.dll` с модулем FTS5 (входит в состав Windows 11, дополнительных установок не требует).
- **Инициализация worktree-политики:** в новом клоне или linked worktree выполните:

```powershell
pwsh -NoProfile -File scripts/github/configure-local.ps1
```

## 2. Первый запуск

1. Проверьте готовность среды, worktree-аудит и целостность локальной базы знаний за 1 команду:

```powershell
pwsh -NoProfile -File scripts/df.ps1 doctor -Json
```

2. Соберите локальный индекс БЗ 2.0 (`SQLite FTS5`) и убедитесь в наличии `status: ready`:

```powershell
pwsh -NoProfile -File scripts/df.ps1 kb index
```

3. Запустите локальный Command Center UI (`project-viewer`):

```powershell
pwsh -NoProfile -File scripts/df.ps1 viewer start -RegistryPath "<путь-к-registry.json>" -Port 8765
```

4. Сквозной Quickstart `Lite` (требования -> API -> тест -> ZIP -> clean-room UAT проверка, `DF-30`):

```powershell
# Шаг 1: скаффолдинг Lite/C1 и стартовые структурные гейты + Test-Oracle
pwsh -NoProfile -File scripts/df.ps1 new -Name my-lite-api -Destination "<out-projects>" -Profiles go-service,ts-web -Tier C1 -RiskProfile Lite
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Spec -RiskProfile Lite
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Intake -RiskProfile Lite
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Contract -Strict
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Oracle -Strict

# Шаг 2: добавьте spec/acceptance/fr-001.feature (@FR-001 @NFR-001 и @negative), сгенерируйте каркас и выполните красный/зелёный цикл
pwsh -NoProfile -File scripts/df.ps1 spec scaffold-tests -ProjectRoot "<out-projects>\my-lite-api" -Stack go-service
# Замените TODO в сгенерированном приёмочном тесте реальными проверками (GET /health, @negative GET /unknown), прогоните `go test ./...` и строгий Oracle:
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -Oracle -Strict

# Шаг 3: закоммитьте код и тесты, затем запишите в plan/traceability.csv (EV-001,<HEAD_SHA>,PASS,done) и сделайте второй коммит traceability
git -C "<out-projects>\my-lite-api" add spec/acceptance tests cmd; git -C "<out-projects>\my-lite-api" commit -m "test: verified acceptance"
# Обновите plan/traceability.csv с точным HEAD SHA первого коммита и закоммитьте plan/traceability.csv, затем сдача:
pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot "<out-projects>\my-lite-api" -SpecConverge -Strict
pwsh -NoProfile -File scripts/df.ps1 handover -ProjectRoot "<out-projects>\my-lite-api" -OutDir "<handover-out>" -DeliveryMode CodeTransfer -IncludeUat -CleanRoomVerify
pwsh -NoProfile -File scripts/df.ps1 handover -VerifyArchive "<handover-out>\my-lite-api-handover.zip" -DeliveryMode CodeTransfer -RequireSbom -RequireUat -Json
```

## 3. Функции и команды CLI

Единая точка входа: `scripts/df.ps1` (или `scripts/df.cmd`). Все команды поддерживают структурированный вывод `-Json`.

- `df help` — В [карте возможностей](../config/capability-map.json#L10) указано 22 команды верхнего уровня (включая `df design` и `df desk`/`ask`/`approve`). В [руководстве T-270 от 7 декабря 2026 года](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/21e4815d494373e3612371c34c16c71c9214a874/docs/studio-v3-guide.ru.md#L63) описание было таким: «перечисляет доступные 17 команд и краткую справку (`df help -Json`)».
- `df version` — показывает версию CLI, PowerShell, текущий commit `HEAD`, ветку и метаданные репозитория.
- `df doctor` — диагностика по 6 базовым контурам (`runtime`, `worktreeAudit`, `kbDoctor`, `kbCheck`, `longPaths`, `templateFeedback`), расширенная проверка `-Deep` (10 проверок, плюс `mcpSmoke`, `depsAudit`, `agentsSync`, `baseSync`) и релизный контроль `df doctor -Release` по 15 проверкам (включая `versionParity`, `changelogEntry`, `guidesParity`, `kbReleaseReady`, `baseSync`, `nodeRuntime`).
- `df task` — полный жизненный цикл изолированных задач и оркестрация:
  - `df task new -TaskId T-NNN -Slug <slug> [-Title <text>] [-DryRun] [-Json]`
  - `df task list [-Json]` — `count` учитывает все записи Git. В таблице `registered = bare + workingDirs + missing`; `workingDirs` включает каталоги с неизвестным состоянием (`unknown`), если `git status` вернул ошибку. В JSON только `state=clean` или `dirty` означает `statusChecked=true`. Для `bare` сохранено прежнее `clean=true` без проверки; для `missing` и `unknown` возвращается `clean=false`.
  - `df task scope -TaskId T-NNN [-BaseRef origin/main]`
  - `df task sync [-BaseRef origin/main] [-Json]` — сверка отставания от целевого `base` до публикации PR.
  - `df task audit`
  - `df task packet -TaskId T-NNN [-RiskProfile Lite|Standard|Full] [-NdaLevel <lvl>] [-ProviderClass local|private-cloud|public-cloud] [-IncludeManualRelay] [-Json]` — проверка границ доступа, `deny_set` защиты trust-handoff, A3 envelope, `max_rework <= 2`, Review Independence и OWASP `ASI01–ASI10` для агентного TaskPacket (`P1–P12` = `specification workflows`).
  - `df task index [-Write] [-DryRun] [-Json]` — генерация и проверка синхронности реестра задач `tasks/INDEX.md`.
  - `df task gc [-BaseRef origin/main] [-DryRun] [-IncludeMergedWorktrees] [-Json]` — безопасная уборка влитых веток `task/*` (`git branch -d` и `-D` при подтверждённом patch-эквиваленте `git cherry`) с защитой активных и нечистых worktrees, неслитых веток и карантина (`config/worktree-quarantine.json`); с `-IncludeMergedWorktrees` также удаляет чистые влитые linked worktrees.
- `df kb` — операции с Dual-KB 2.0 (`check`, `search` вкл. `-Offset`/`-IncludeDraft`, `get`, `context -Ids`, `doctor` с разделом `federation`/`inboxPending`, `index` с O(1) SHA-кэшем, `recall`, `graph`, `reflect`, `radar`, `brief`, `accept`, `capture`, `promote`, `inbox list|show|validate|reject`, `capabilities`, `ingest`), включая федеративный поиск по общей БЗ (`df kb recall -Query <text> -IncludeShared [-RequireSharedKb] [-SharedRoot <dir>]` и режим `DF_REQUIRE_SHARED_KB=1` для `recall`/`promote`/`doctor`, `Shared KB Gate` и `workspace-roots.json` в `${PLUGIN_DATA}`), безопасное предложение принятой записи в inbox общей БЗ (`df kb promote -RecordId <id> [-SharedRoot <dir>] [-Audience portfolio|internal]`, UI promote в Control Center), безопасный офлайн multi-format ingest (`df kb capabilities -Json`, `df kb ingest -Path <file> [-DryRun] [-Json]` для Tier A и Tier B `.docx`/`.pdf` с защитой от zip-bomb, XXE и active PDF) и локальный CLI триажа inbox в общей БЗ (`kb_inbox.py list|validate|accept|reject`). Актуальный срез на 2026-12-23: **40** принятых локальных записей (`knowledge/catalog.json`, Schema 2) и **59** канонических записей в переносной общей БЗ (`0. OBSIDIAN/knowledge/catalog.json`, Schema 2).
- `df gate` — локальные и SDD/AI-проверки качества:
  - `df gate -Quick` для быстрой проверки AST PowerShell, JSON-манифестов, `kb check` и живого `df mcp smoke`;
  - `df gate -Spec [-Strict] [-RiskProfile Lite|Standard|Full]`, `df gate -SpecConverge`, `df gate -Intake [-Strict]`, `df gate -Contract [-Strict]`, `df gate -Lifecycle [-TargetState <state>]`, `df gate -Capabilities`, `df gate -HighTrust` — движок `SpecEngine.psm1` (EARS, MoSCoW+RFC2119, структурированный `N/A`, Gherkin `@ID`, ADR-02 `Test-DfS2AutoBreaker`, OpenAPI 3.x + RFC 9457, `plan/traceability.csv`, гейты `G4/Merge(G7)/G6/G9/G10`), реестр возможностей адаптеров и локальный детектор `HIGH_TRUST_CHANGE`.
  - `df gate -Oracle [-Strict]` и `df gate -AgenticSbom` — Test-Oracle античит (AST PowerShell, слабые assertions `ORACLE_WEAK_ASSERTION`, skips, тавтологии) и инвентаризация AI-цепочки `AGENTS.md` / контракты `orch.*.v1` / `capabilityRegistry` / `P1–P12` / MCP.
  - `df gate -PushSize` для контроля лимита push 10 MiB / 40 MiB и запрещённых бинарников через `scripts/verify-push-size.ps1`, `df gate -Full` для полного конвейера `quality-gate.ps1`.
- `df spec` — линтинг спеки, сверка `SpecConverge`, бюджет-манифест контекста (`df spec context-pack -BudgetTokens <n> [-TaskId T-NNN]`) и генерация Oracle-безопасных каркасов тестов (`df spec lint`, `df spec converge`, `df spec scaffold-tests -Stack ts-web|go-service|py-api [-DryRun] [-Force] [-Json]`).
- `df pr` — статус открытых PR, preflight перед слиянием и аудит account/repo-защит (`df pr status -Number <N>`, `df pr preflight -Number <N> -HeadSha <sha> -BaseSha <sha> -MergeResultSha <sha> -RunId <id>`, `df pr safeguards [-Json]`).
- `df viewer` — управление панелью мониторинга (`df viewer start -RegistryPath <file> -Port 8765`, `df viewer sync -RegistryPath <file>`).
- `df mcp` — В [карте возможностей](../config/capability-map.json#L38) указан **41** инструмент (**30** базовых, **4** расширения оркестратора `orch_*` и **7** инструментов дизайна `design_*`). [Состав каталога (исторический срез на 34)](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/41cc886c0e8b9ce6ee1c1252a79478beaae3d0b0/spec/%D0%A1%D0%9E%D0%A1%D0%A2%D0%9E%D0%AF%D0%9D%D0%98%D0%95.md#L104): 30 базовых и 4 расширения оркестратора. По FR-011 обязательны 30 базовых инструментов. Все 4 расширения `orch_*` и 7 `design_*` остаются в каталоге. Действующие проверки каталога требуют все **41** инструмент; это пояснение их не меняет. Размер каталога не показывает охват проверки `smoke`. Описание из [руководства T-270 от 7 декабря 2026 года](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/21e4815d494373e3612371c34c16c71c9214a874/docs/studio-v3-guide.ru.md#L84): «локальный Control Plane по протоколу JSON-RPC 2.0 (`df mcp start`, `df mcp manifest -Json` для подключения IDE, `df mcp smoke -Json` для живой stdio-проверки всех `30` инструментов: `project_brief`, `kb_recall`, `kb_graph`, `kb_capture_draft`, `task_get_context`, `gate_run`, `task_list`, `deps_audit`, `profile_list`, `handover_preview`, `doctor_report`, `backup_verify`, `profiles_catalog`, `project_scaffold_preview`, `task_gc_preview`, `agents_sync_preview`, `deps_sbom`, `kb_promote_preview`, `artifact_verify_signature`, `kb_ingest_capabilities`, `spec_lint`, `spec_converge`, `lifecycle_status`, `task_packet_preview`, `test_oracle_audit`, `agentic_sbom`, `handover_cleanroom_verify`, `intake_audit`, `contract_audit`, `spec_scaffold_tests_preview`)».
- `df agents` — синхронизация тонких адаптеров ИИ с контролем 200-строчного бюджета корневого `AGENTS.md` и обнаружением вложенных инструкций (`df agents sync [-OutDir <dir>] [-DryRun] [-Json]` генерирует `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/00-core.mdc`).
- `df new` — фабрика изолированных продуктовых репозиториев:
  - `df new -ListProfiles -Json` — показывает 9 профилей (`ts-web`, `py-api`, `py-data`, `go-service`, `flutter-app`, `docker-infra`, `rust-service`, `dotnet-api`, `db-stack`), тиры `C1/C2/C3` и классы NDA.
  - `df new -Name <name> -Destination <dir> -Profiles ts-web,py-api -Tier C2 -RiskProfile Lite|Standard|Full -NdaLevel strict-local-only [-ClientName <client>] [-ClientContour] [-StartDate YYYY-MM-DD] [-PlannedTasks <n>] [-PlannedHours <h>] [-HoursPerDay <h>] [-WorkDaysPerWeek 5|6|7] [-RateRub <n>] [-PlannedAiUsd <usd>] [-RiskBufferPct <pct>] [-DryRun] [-Json]` создаёт каркас: EARS-спецификация `spec/spec.md`, стартовый план `plan/project-plan.json`, сводка `spec/delivery-brief.md` и Walking Skeleton CI. Для HTTP-профилей добавляется OpenAPI 3.1 + RFC 9457; при `-ClientContour` также создаются шаблоны `client/{SOW,offer,change-order,acceptance-act}.md`.
    - **Lite.** Фабрика не создаёт анкету и протокол. Успех `df gate -ProjectRoot "<project>" -Intake -RiskProfile Lite` на новом каркасе не означает, что заказчик ответил на вопросы или принял работу.
    - **Standard и Full.** Фабрика добавляет `intake/protocol.md`, `intake/questions.md`, `intake/assumptions.md`, `spec/glossary.md`, сценарии Gherkin, `plan/traceability.csv`, шаблоны `.github/PULL_REQUEST_TEMPLATE.md` и `.github/ISSUE_TEMPLATE/`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/constitution.md` и ADR-0001. При первой проверке пустой протокол даёт `INTAKE_PROTOCOL_EMPTY`, а 12 вопросов имеют статус `OPEN` и ответ `Pending`. Это ожидаемый результат, не ошибка создания проекта. Запишите подтверждённые факты отдельно от интерпретаций и предположений, внесите полученные ответы и повторите проверку с тем же профилем.
  - В новом `.df-template-origin.json` поле `templateCommitSha` содержит HEAD шаблона при создании (`templateCommitState: available`), а не первый коммит нового проекта. Для `available` корни запущенной фабрики, выбранного шаблона и открытого Git-репозитория должны совпадать. Содержимое `df.ps1`, ProjectFactory, KbIndex и каталога профилей сверяется с этой ревизией. Для смешанного источника, незакоммиченных изменений этих входов, неполной копии или экспорта без Git сохраняются 40 нулей и `templateCommitState: unavailable`; нули не подтверждают происхождение. При обновлении статус и SHA сверяются с содержимым участвующих файлов, а не только с именем ветки. У нового проекта это пути из исходного паспорта, у полной копии учитываются и дополнительные управляемые файлы. Если версия на диске отличается от коммита, допустимое обновление сохраняется без подтверждённого SHA. То же правило действует при копировании и создании отметки о происхождении. Перед заменой штатная команда сверяет SHA-256 подготовленных файлов с планом обновления. Если входные данные изменились и появилась ошибка `TEMPLATE_SOURCE_CHANGED`, повторите предварительную проверку. Старые паспорта не исправляются задним числом.
- `df handover` — экспорт и clean-room верификация очищенного клиентского пакета через временный `staging`-каталог на том же томе (при сбое целевой `OutDir` остаётся без полу-сформированных файлов) с использованием отслеживаемого дерева по умолчанию для Git-проектов (на уровне PowerShell API `Export-DfHandoverPack` доступны `-CommitSha`, `-TrackedOnly`, `-AllowUntracked`, `-Allowlist`, `-IncludeSourceInSaaS`), CycloneDX 1.5 `sbom.cdx.json`, `HANDOVER-MANIFEST.json`, UAT/Release Notes/`RETIRED-CHECKLIST.md`, раздельными контрактами `-DeliveryMode CodeTransfer|SaaS` (`SaaS` исключает исходники `src/`, `scripts/`, `app/`, `lib/` и файлы кода), разделением `G7 != G9 != G10` (`G9-RELEASE-AUTH.md` + `G10-ACCEPTANCE-ACT.md` при `-ClientContour`), Zero Unverified Delivery Claims Guard (`df handover -VerifyClaims -ClaimsJsonPath <json>`) и ECDSA P-256 подписью `.sig.json`:
  - **Источник.** В Git режим `sourceMode: git-tree` указывает на отслеживаемое дерево конкретного `commitSha`. Обычный экспорт вне Git (`sourceMode: filesystem`, `commitSha: null`) — снимок файлов, не релиз. Поле `sourceNotice` в результате и манифесте, а также пометка в досье указывают, что коммит не подтверждён. Сам экспорт, даже из Git, не разрешает выпуск и не подтверждает приёмку.
  - `df handover -OutDir <dir> [-ProjectRoot <dir>] [-DeliveryMode CodeTransfer|SaaS] [-ClientContour] [-IncludeUat] [-IncludeReleaseNotes] [-IncludeRetiredChecklist] [-CleanRoomVerify] [-SigningKeyPath <pem>] [-Signer <name>] [-SkipSbom] [-MaxFileBytes <n>] [-DryRun] [-Json]`
  - `df handover -VerifyArchive <zip> [-PublicKeyPath <pem>] [-DeliveryMode CodeTransfer|SaaS] [-RequireSbom] [-RequireUat] [-RequireRunbooks] [-Json]` — автономная проверка архива с потоковым SHA-256 и лимитами защиты от zip-bomb (`MaxEntries`, `MaxTotalUncompressedBytes`, `MaxEntryBytes`, `MaxCompressionRatio` в `Test-DfCleanRoomHandover`).
  - Расширенный API модулей `ProjectHandover.psm1` / `StudioSigning.psm1`:
    - Clean-room экспорт из tracked Git-дерева: `Export-DfHandoverPack -ProjectRoot <dir> -OutDir <dir> -CommitSha <sha> [-TrackedOnly] [-Allowlist <paths>]`
    - Экспорт с допуском untracked-файлов рабочей директории (несовместимо с `-CommitSha` / `-TrackedOnly`): `Export-DfHandoverPack -ProjectRoot <dir> -OutDir <dir> -AllowUntracked [-IncludeSourceInSaaS]`
    - Проверка архива и подписи с пиннингом и лимитами ZIP: `Test-DfCleanRoomHandover -ArchivePath <zip> -ExpectedKeyFingerprint <sha256> [-RequirePinnedKey] [-MaxEntries <n>] [-MaxEntryBytes <n>] [-MaxTotalUncompressedBytes <n>] [-MaxCompressionRatio <n>]`, `Test-DfArtifactSignature -ArtifactPath <file> -SignaturePath <sig.json> -ExpectedKeyFingerprint <sha256> [-RequirePinnedKey]`.
  - Отчёт `Test-DfCleanRoomHandover` и `HANDOVER-MANIFEST.json` явно разделяют 4 независимых состояния: `archiveIntact` (`archiveIntegrity`: `VERIFIED|FAIL|NOT_RUN`), `signatureVerified` (`signatureTrust`: `PINNED_TRUSTED|CRYPTO_VALID_UNPINNED|SIGNED_UNVERIFIED|UNSIGNED|FAIL`), `deployed` (`cleanRoomDeploy`: `NOT_RUN`), `uatPassed` (`uatScenarios`: `NOT_RUN`). **`VerifyArchive` подтверждает только целостность и подпись архива и никогда не заявляет `deployed=true` или `uatPassed=true`, а невыверенная подпись при экспорте не помечается как `signatureVerified=true` или `PINNED_TRUSTED`.**
- `df backup` — резервное копирование (с опциональным слоем inbox и защитой от zip-bomb), репетиция восстановления, криптоподпись ECDSA P-256 и проверка архивов Control Plane:
  - `df backup run -OutDir <dir> [-ExtraPaths <csv>] [-IncludeInbox] [-SigningKeyPath <pem>] [-Signer <name>] [-DryRun] [-Json]`
  - `df backup verify -ArchivePath <zip> [-PublicKeyPath <pem>] [-Json]`
  - `df backup drill [-ProjectRoot <dir>] [-Json]`
  - `df backup keygen -OutDir <dir> [-Name <stem>] [-Force] [-Json]`
  - `df backup sign -ArtifactPath <file> -PrivateKeyPath <pem> [-Signer <name>] [-Json]`
  - `df backup verify-sig -ArtifactPath <file> [-SignaturePath <sig.json>] [-PublicKeyPath <pem>] [-Json]`
- `df deps` — аудит цепочки поставок (`df deps audit [-ProjectRoot <dir>] [-Tier C1|C2|C3] [-SarifOutPath <file>] [-Json]`, вкл. `DEPS_DB_FLOATING_IMAGE` и экспорт SARIF 2.1.0 L2 без путей хоста) и оффлайн-генерация детерминированного CycloneDX 1.5 SBOM с PURL/OCI по всем 9 стекам (`df deps sbom [-ProjectRoot <dir>] [-OutPath <file>] [-Json]`).
- `df profile` — управление локальным хранилищем клиентских профилей Git identity и NDA (`df profile list|add|show|apply|remove -VaultPath <json>`).
- `df template` — обратная передача улучшений самой папки разработки из рабочих копий на любых дисках обратно в Эталон (`TemplateFeedback.psm1`):
  - `df template clone -Destination <dir> [-InitGit] [-LinkTemplate] [-DryRun] [-Json]` — создаёт чистую изолированную рабочую копию Эталона с паспортом `.df-template-origin.json` и журналом `TEMPLATE-IMPROVEMENTS.md`;
  - `df template stamp [-TemplateRoot <dir>] [-FromCurrent] [-DryRun] [-Json]` — обновляет/проставляет `.df-template-origin.json` на существующей рабочей папке;
  - `df template diff [-Json]` — выявляет локальные изменения управляемых файлов Эталона отдельно от кода продукта;
  - `df template capture -Title <text> -Category <cat> -Problem <text> -Solution <text> [-Severity p0|p1|p2|p3] [-Files <csv>] [-Verification <semicolon-sep>] [-IncludePatch] [-DryRun] [-Json]` — прогоняет описание и diff через санитарный барьер и фиксирует наработку в `TEMPLATE-IMPROVEMENTS.md` и `data/template-feedback/outbox/`;
  - `df template push [-TemplateRoot <dir>] [-Id <IMP-...>] [-DryRun] [-Json]` — доставляет неотправленные наработки напрямую в `<TemplateRoot>/data/template-inbox/pending/`;
  - `df template export -OutPath <file.zip> [-IncludePushed] [-SigningKeyPath <pem>] [-Signer <name>] [-DryRun] [-Json]` — упаковывает неотправленные наработки в переносной `.zip` + `.sha256.json` (и опциональную ECDSA P-256 подпись `.sig.json`) для другого ПК/диска;
  - `df template inbox list|show|validate|import|accept|reject` — триаж входящих наработок внутри Эталона (`import -BundlePath <zip> [-PublicKeyPath <pem>] [-ExpectedKeyFingerprint <sha256>] [-RequirePinnedKey]`, `accept -Id <IMP-...> [-TaskId T-NNN]`, `reject -Id <IMP-...> -Reason <text>`);
  - `df template check-updates [-TemplateRoot <dir>] [-Json]` — сверяет управляемые файлы рабочей копии с актуальным Эталоном (`fastForward`, `newInTemplate`, `conflicts`, `localOnlyModified`);
  - `df template upgrade [-TemplateRoot <dir>] [-Force] [-DryRun] [-Json]` — обновляет безопасные изменения Эталона с сохранением локального rollback-снимка и fail-closed остановкой при конфликтах;
  - `df template rollback -BackupId <id> [-DryRun] [-Json]` — восстанавливает управляемый слой рабочей копии к состоянию до `df template upgrade`.
- `df orch` — управление локальным SQLite WAL ledger и машиной состояний мультиагентного оркестратора ARBITER (`orchestrator/`):
  - `df orch init [-DbPath <file.sqlite>] [-ImportScoreboard <json>] [-Json]` — инициализирует SQLite WAL БД (`.work/arbiter/runtime.sqlite` по умолчанию, с блокировкой путей облачной синхронизации) и при необходимости импортирует базовую статистику моделей;
  - `df orch status|lease-info [-DbPath <file.sqlite>] [-Json]` — показывает состояние волн, задач, активных запусков, лизинга координатора и целостности цепочки событий;
  - `df orch events [-TaskId <T-NNN>] [-Limit <n>] [-DbPath <file.sqlite>] [-Json]` — выводит аудит-журнал событий `events`;
  - `df orch verify-chain [-DbPath <file.sqlite>] [-Json]` — проверяет криптографическую SHA-256 hash-chain целостность журнала событий с fail-closed отказом при подмене;
  - `df orch stats [-Provider <id>] [-Model <id>] [-Channel <CLI|API|IDE_RELAY|LOCAL>] [-OnlyGreen] [-DbPath <file.sqlite>] [-Json]` — возвращает статистику по моделям, токенам, кэшу, стоимости и индикатору `GREEN`/`RED`;
  - `df orch reconcile [-BootId <id>] [-DbPath <file.sqlite>] [-Json]` — сверяет прерванные запуски после крэша/перезагрузки (`STARTING`/`RUNNING` -> `QUEUED` или `NEEDS_OWNER`).
- `df design` — движок автоматизированной дизайн-системы DF Design Engine v2.0 (`DesignEngine.psm1`):
  - `df design tokens [-Mode check|build] [-Target tailwind-v4|ts|flutter|xaml|cli|variables|all] [-OutDir <dir>] [-Json]` — проверка и компиляция 3-слойных W3C DTCG токенов в OKLCH с математическим замком WCAG 2.2 AA (`0.04045` без округления) + APCA `Lc`;
  - `df design synthesize [-ProjectId <id>] [-Domain <text>] [-IdentityMode bespoke|family|utility-lite] [-Json]` — оффлайн-синтез 3 контрастных концептов `Design DNA` для гейта `G4` с проверкой `Portfolio Fingerprint < 0.35`;
  - `df design themes [-Json]` — выдача 18 сертифицированных схем `multi-accent` (9 акцентов × 2 темы по Правилу 7);
  - `df design catalog -Query <text> [-Json]` — оффлайн BM25-поиск по 8 архетипам и 7 экранным playbooks;
  - `df design audit [-ProjectRoot <dir>] [-Strict] [-SarifOutPath <file>] [-Json]` и `df gate -Design [-Strict] [-SarifOutPath <file>]` — аудит `DS-SLOP-01..20` с экспортом SARIF 2.1.0 L2.
- `df desk` — управление операторским контуром DF Studio Desk (`OperatorDesk.psm1`, треды `df.dialog.v0` в локальном `dataRoot` вне Git/облачных папок, двухуровневый Пульт ИИ `ai-roster.json`, pre-dispatch `Dual-KB 2.0`, мост в каталоги очередей агентов и хаб релиза, 90-дневный TTL с ручной/автоочисткой и чистый экспорт итогов в Git):
  - `df desk init [-DataRoot <dir>] [-Force] [-Json]`
  - `df desk roster list|enable|disable|lead|add|set [-DataRoot <dir>] [-AgentId <id>] [-Json]`
  - `df desk new -Title <text> [-Intent <intent>] [-DispatchMode <mode>] [-TaskId T-NNN] [-DataRoot <dir>] [-ProjectRoot <dir>] [-Json]`
  - `df desk list|read [-ThreadId <id>] [-DataRoot <dir>] [-Json]`
  - `df desk dispatch -ThreadId <id> (-Prompt <text>|-PromptFile <file>) [-Agents <csv>] [-Preset <id>] [-AllEnabled] [-DispatchMode <mode>] [-LeadAgentId <id>] [-QuorumMin <n>] [-ExchangeRoot <dir>] [-SharedKbRoot <dir>] [-IncludeManualRelay] [-AllowRedactedManualRelay] [-DryRun] [-Json]`
  - `df desk collect|synthesize -ThreadId <id> [-AgentId <id>] [-QuorumMin <n>] [-ForceQuorum] [-Json]`
  - `df desk export -ThreadId <id> -TaskId T-NNN [-DryRun] [-Json]` — экспортирует только финальный синтез и решения гейтов (`6А`).
  - `df desk purge [-Mode manual|auto] [-TtlDays 90] [-ThreadId <id>] [-Archive] [-DryRun] [-Json]`
  - `df desk status [-DataRoot <dir>] [-ExchangeRoot <dir>] [-HubRoot <dir>] [-OwnerDecisionsPath <file>] [-Json]`
- `df ask` — запись вопроса/сообщения оператора в тред Studio Desk (`-ThreadId <id>`, `-Text <text>` или `-TextFile <file>`, `-ClientMessageId <id>`, `-ExpectedVersion <n>`, `-Intent question` по умолчанию строго read-only без создания ветки/`worktree`/`permit`).
- `df approve` — идемпотентное утверждение раздельных гейтов оператора (`-ThreadId <id>`, `-GateType DISPATCH|SCOPE_EXPAND|G4_SPEC|G7_MERGE|G9_RELEASE|G10_UAT|POLICY_ADMIN|KILL_SWITCH`, `-Decision APPROVED|REJECTED|NEEDS_REWORK`, `-OperationKey <key>`, `-TargetSha256 <sha>`, `-ConfirmStep2`, `-Rationale <text>`).

## 4. Настройки

- **Стековые профили и классы качества:** задаются декларативно в `config/project-profiles.json` (`tiers`: `C1` от `70%`, `C2` от `80%`, `C3` от `90%` покрытия; `ndaLevels`: `public`, `private-cloud-ai-ok`, `strict-local-only`; `windowsEnvHygiene` и `unsupportedTargets`: `iOS -> BLOCKED_ON_WINDOWS`).
- **Локальный кэш БЗ `.index/`:** каталог `.index/` (включая `kb.sqlite`, `shared-*.sqlite` и SQLite WAL/SHM-журналы) содержит только перестраиваемый локальный индекс, не коммитится в Git, исключается из `df handover` и обновляется командой `df kb index` (перед ручной очисткой закройте процессы `df-mcp` и `project-viewer`).
- **Паспорт проекта (`.etalon.json`) и план сроков/бюджета (`plan/project-plan.json`):** хранят `projectId`, `name`, `tier`, `ndaLevel`, `profiles` и расчётный график/бюджет с 1-го дня; автоматически читаются и синхронизируются панелью **DF Control Center** (`5` верхних групп / `15` левых представлений, паспорт сроков/цены, графики `По дням / неделям / месяцам` и авто-обнаружение проектов из `Projects/*`).
- **UI Command Center (`scripts/project-viewer.html`):**
  - По Правилу 7 доступны три режима темы (`system|light|dark`) и девять акцентов (`blue..teal`): 27 вариантов настройки (3 × 9). Режим `system` использует светлую или тёмную тему ОС. Получается 18 цветовых сочетаний (2 × 9) с контрастом не ниже `4.5:1` (WCAG 2.2 AA, включая `.heat-3`/`.heat-4` через `--vel-heat-ink`). Интерфейс также поддерживает фокус `.vel-bar:focus-visible`, `aria-live="polite"`, `role="group"`/`role="button"`/`aria-pressed` и режим `prefers-reduced-motion`.
  - Поддерживает переключение всех `10` утверждённых локалей по Правилу 15 (`ru`, `en`, `zh-Hans`, `hi`, `es`, `ar` RTL с `<bdi>` + `dir="ltr"` изоляцией и хронологической LTR-полосой графиков, `fr`, `bn`, `pt-BR`, `de`; `87` ключей × `10` языков = `870` строк), метрики `OAR` (`<= 8m` target / `> 20m` alert), `CALIBRATING (n < 15)`, коридор ревьюверов `60-85%`, приоритизацию Exception Queue с `why` и индикацию `Dry-Run / Preview`, защищённые endpoint-ы `GET /studio`, `GET /studio-kb`, портфельный SDD-дашборд `GET /project-sdd?project=<id>` и автообновление (`Выкл / 30s / 60s`).

## 5. Ошибки и восстановление

- `TASK-SCOPE=FAIL`: файлы изменены вне списка `## Зона файлов` активной карточки `tasks/T-NNN*.md`; перенесите правки или обновите согласованную зону карточки.
- `WORKTREE_AUDIT_*`: незакоммиченный мусор в соседнем worktree или несовпадение worktree Git identity; выполните `df task audit` и при необходимости `scripts/github/configure-local.ps1` внутри проблемного worktree.
- `KB2_INVALID_PATH` / `KB2_REPARSE_POINT`: команда заблокировала UNC-путь, устройство Win32 или точку повторной обработки (junction/symlink) по fail-closed политике безопасности — укажите обычный локальный путь на диске.
- `HANDOVER_SECRET_DETECTED:<file>` / `HANDOVER_OUTDIR_INSIDE_SOURCE` / `CLEANROOM_SAAS_SOURCE_LEAK` / `CLEANROOM_ZIP_BOMB`: сдача заблокирована из-за обнаруженного токена/ключа в исходниках, попытки экспорта внутрь исходного репозитория, утечки исходного кода в `DeliveryMode=SaaS` или превышения потоковых лимитов распаковки ZIP (`maxEntries`, `maxEntryBytes`, `maxTotalUncompressedBytes`, `maxCompressionRatio`); при сбое сборки или `CleanRoomVerify` публикация из `staging` отменяется.
- `BACKUP_ARCHIVE_SHA_MISMATCH` / `BACKUP_ZIP_SLIP_DETECTED` / `SIGNING_*`: архив бэкапа повреждён, содержит traversal-пути, не прошёл ECDSA P-256 проверку подписи, не соответствует закреплённому ключу/отпечатку (`SIGNING_PINNED_KEY_REQUIRED`, `SIGNING_FINGERPRINT_MISMATCH`, `SIGNING_KEY_MISMATCH`) или предпринята попытка генерации ключа внутри репозитория (`SIGNING_KEY_INSIDE_REPO`); храните приватные ключи во внешнем каталоге и перепроверьте подписанный артефакт.
- `KB_INGEST_*`: безопасный отказ локального ingest при zip-bomb/XXE в `.docx` (`KB_INGEST_ZIP_BOMB` / `KB_INGEST_XML_UNSAFE`), активном содержимом в `.pdf` (`KB_INGEST_PDF_ACTIVE_CONTENT`), секретах (`KB2_POSSIBLE_SECRET`) или неподдерживаемом формате Tier C/D (`KB_INGEST_UNSUPPORTED_FORMAT`).
- `MCP_NDA_EGRESS_BLOCKED` / `MCP_CRON_WRITE_FORBIDDEN`: сервер `df-mcp` заблокировал облачный вызов на проекте `strict-local-only` или попытку прямой записи в БЗ от фонового `cron`.

## 6. Конфиденциальность и NDA

- **Строгий локальный периметр (`strict-local-only`):** `df-mcp` блокирует вызовы с `cloudEgress: true`; `df kb recall` и `df kb graph` изолируют выдачу строго по `projectId` и `audience`.
- **Санитизация клиентской сдачи (`df handover`):** в Git-репозиториях пакет собирается строго из tracked-дерева точного `CommitSha` (игнорируя грязные локальные/untracked файлы), при обходе ФС исключённые каталоги (`.git`, `node_modules`, `.venv`, `.worktrees`, `.index` и др.) отсекаются до чтения файлов, в режиме `SaaS` исключаются исходники (`src/`, `scripts/`, `app/`, `lib/` и файлы кода), а также принудительно удаляются `.env*`, ключи `*.pem`/`*.key`, локальные БД `*.sqlite*`, внутренние инструкции агентов (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`) и артефакты студии (`project-viewer.*`, `ProjectCbrFx.psm1`).
- **Карантин зависимостей (`df deps audit` и `df deps sbom`):** проверяет наличие 7-дневного задержного окна в `.npmrc` (`minimum-release-age >= 10080`, `save-exact=true`), наличие lockfiles и pinned-образов по всем 9 стекам (`ts-web`, `py-api`, `py-data`, `go-service`, `flutter-app`, `docker-infra`, `rust-service`, `dotnet-api`, `db-stack`), запрет `FROM ...:latest` / `USER root` в `Dockerfile` и формирует оффлайн CycloneDX 1.5 SBOM с PURL/OCI.

## 7. Поддержка и проверки

Для полного локального подтверждения перед публикацией и merge используйте:

```powershell
pwsh -NoProfile -File scripts/df.ps1 gate -Full
pwsh -NoProfile -File scripts/df.ps1 task scope -TaskId T-NNN
pwsh -NoProfile -File scripts/df.ps1 pr preflight -Number <N> -HeadSha <head> -BaseSha <base> -MergeResultSha <merge> -RunId <run>
```

Проверить состояние живых PR и запусков GitHub Actions можно в [списке PR репозитория](https://github.com/g0ldenc0de2027/Development-folder-V.2/pulls) и на [странице Actions](https://github.com/g0ldenc0de2027/Development-folder-V.2/actions).

## 8. Десктопная сборка и установка (`T-284`)

- **Сборка дистрибутива (вне репозитория):**
  ```powershell
  pwsh -NoProfile -File scripts/build-desktop-installer.ps1 -OutDir <external-release-dir> -BuildExe
  ```
  Скрипт формирует детерминированный пакет, контрольные суммы `SHA256SUMS.txt` и при наличии `iexpress.exe` собирает Windows `.exe` инсталлятор строго во внешний каталог `$OutDir` (в Git бинарные `.exe` не коммитятся).
- **Безопасность и хранение данных:** десктопная оболочка привязана к `127.0.0.1` с одноразовым Bearer-токеном запуска, разделяет 3 рантайма (`Renderer` без доступа к Node/OS API) и требует локальный каталог данных NTFS вне `OneDrive`/`Dropbox`/`Google Drive` (сохраняется при обновлении и удалении через `uninstall.ps1`).
