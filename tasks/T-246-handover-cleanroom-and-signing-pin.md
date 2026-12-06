# T-246 — Clean-room экспорт по Git SHA, контракты SaaS/CodeTransfer, потоковые лимиты ZIP/SHA-256, staging и пиннинг ключа подписи (DF-07..12, A03-06)

Статус: in_progress

## Зона файлов

- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/StudioSigning.psm1`
- `docs/studio-v3-guide.ru.md`
- `tests/df-handover-regressions.ps1`
- `tests/df-signing-checks.ps1`
- `tasks/T-246-handover-cleanroom-and-signing-pin.md`

## Приёмка

- DF-07 (Clean-Room Git Tree): Export-DfHandoverPack в ProjectHandover.psm1 собирает релизный пакет строго из tracked Git-дерева точного commit SHA (git ls-files / git show или allowlist-манифеста -TrackedOnly / по умолчанию в Git-репозитории без включения грязных untracked/локальных файлов с диска), сохраняя поддержку explicit allowlist / non-Git test fixtures если -AllowUntracked / нет .git.
- DF-08 (Раздельные контракты SaaS / CodeTransfer): Для DeliveryMode='SaaS' по умолчанию исключаются исходники (исключаются src/, scripts/, app/, lib/ и исходный код если не задано иное), оставляя runbooks/SBOM/manifest/specs/deployment descriptors, тогда как CodeTransfer включает полный разрешённый tracked payload. Test-DfCleanRoomHandover проверяет соблюдение контракта DeliveryMode='SaaS' (ошибка CLEANROOM_SAAS_SOURCE_LEAK при наличии исходников).
- DF-09 (Разделение состояний верификации): В отчётах Test-DfCleanRoomHandover и Export-DfHandoverPack, а также в docs/studio-v3-guide.ru.md явно разделены состояния `archiveIntact`, `signatureVerified`, `deployed`, `uatPassed` (VerifyArchive подтверждает только целостность/подпись архива, но никогда не заявляет deployed=true или uatPassed=true).
- DF-10 & A03-06 (Потоковые лимиты и streaming SHA-256): В ProjectHandover.psm1: (1) при обходе директории исключённые каталоги (.git, node_modules, .venv и др.) отсекаются ДО чтения файлов (без слепого Get-ChildItem -Recurse с ReadAllBytes на всё дерево); (2) Get-HandoverFileSha256Hex читает файл и итоговый ZIP потоково через SHA256.Create().ComputeHash($stream) без [IO.File]::ReadAllBytes большого архива целиком; (3) в Test-DfCleanRoomHandover проверка подписи/распаковка ZIP защищена жёсткими лимитами (maxEntries, maxTotalUncompressedBytes, maxEntryBytes, maxCompressionRatio для защиты от zip-bomb) до полного Extract/CopyTo.
- DF-11 (Публикация через staging): Export-DfHandoverPack записывает артефакты во временный staging-каталог и переносит/коммитит в целевой OutDir только после прохождения сборки/CleanRoomVerify; при сбое целевой OutDir не содержит полу-сформированных файлов.
- DF-12 (Пиннинг ключа в StudioSigning.psm1): Test-DfArtifactSignature поддерживает -ExpectedKeyFingerprint (и/или -RequirePinnedKey) и никогда молча не доверяет произвольному встроенному publicKeyPem из .sig.json при строгой проверке: несовпадение ExpectedPublicKeyPath / ExpectedKeyFingerprint или отсутствие доверенного ключа при RequirePinnedKey даёт явный fail (`SIGNING_PINNED_KEY_REQUIRED` / `SIGNING_FINGERPRINT_MISMATCH`). Также ProjectHandover.psm1 и StudioSigning.psm1 используют потоковый SHA-256 при подписи крупных файлов.
- TDD: Расширены позитивные/негативные тесты в tests/df-handover-regressions.ps1 (грязные untracked файлы не попадают при Git SHA, SaaS не отдаёт исходники, zip-bomb / max entries limit, откат при сбое до staging publish, 4 развёрнутых статуса) и tests/df-signing-checks.ps1 (пиннинг по отпечатку + RequirePinnedKey + потоковое хэширование). Карточка tasks/T-246-handover-cleanroom-and-signing-pin.md без путей хоста.

## TaskPacket

- req_id: DF-07, DF-08, DF-09, DF-10, DF-11, DF-12, A03-06
- risk_profile: Full
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY

## Проверка в стенде

- `Export-DfHandoverPack` в `scripts/lib/ProjectHandover.psm1` нормализует `DeliveryMode` (`CodeTransfer|SaaS`), проверяет наличие `.git` у корня/предков (`Test-HandoverGitAncestor`), в Git-репозитории без `-AllowUntracked` не допускает silent fallback на ФС (`HANDOVER_GIT_SNAPSHOT_FAILED` / `HANDOVER_GIT_COMMIT_REQUIRED`), передаёт `--no-replace-objects` во все вызовы `git`, материализует метаданные/манифесты снимка в изолированный временный каталог, исключает исходники (`src/`, `scripts/`, `app/`, `lib/` и файлы кода, включая корневые `.fs`/`.swift`/`.vue`) при `DeliveryMode='SaaS'`, использует потоковый SHA-256 (`Get-HandoverFileSha256Hex`) и выполняет атомарную публикацию через sibling `staging`-каталог единым `[IO.Directory]::Move` (в т.ч. для пустого существующего `OutDir` после non-recursive `Delete`, не трогая непустой `OutDir`).
- Неподтверждённая подпись при экспорте без `CleanRoomVerify` фиксируется как `signed = $true`, `signatureVerified = $false`, `signatureTrust = 'SIGNED_UNVERIFIED'` (без ложного `PINNED_TRUSTED`).
- `Test-DfCleanRoomHandover` открывает один `[IO.FileStream]`, проверяет EOCD/ZIP64 и Central Directory (`Test-HandoverZipEocdMaxEntries`) на том же потоке до `ZipArchive`, соблюдает лимиты (`MaxEntries`, `MaxEntryBytes`, `MaxTotalUncompressedBytes`, `MaxCompressionRatio`), проверяет `CLEANROOM_SAAS_SOURCE_LEAK`, отклоняет пустой `-ExpectedKeyFingerprint` (`CLEANROOM_INVALID_FINGERPRINT`) и разделяет 4 состояния (`archiveIntact`/`archiveIntegrity`, `signatureVerified`/`signatureTrust`, `deployed=false`/`cleanRoomDeploy='NOT_RUN'`, `uatPassed=false`/`uatScenarios='NOT_RUN'`).
- `scripts/lib/StudioSigning.psm1` добавляет `-ExpectedKeyFingerprint`, `-RequirePinnedKey`, явный отказ `SIGNING_INVALID_FINGERPRINT` на пустом отпечатке и потоковый SHA-256 (`Get-SigningFileSha256Hex`).
- Проверки `tests/df-signing-checks.ps1` (20/20 PASS) и `tests/df-handover-regressions.ps1` (124/124 PASS) с выделенным коротким `TempRoot`, а также `tests/df-backup-regressions.ps1`, `tests/df-mcp-regressions.ps1` и `tests/df-docs-and-gc-regressions.ps1` пройдены с exit `0`.
