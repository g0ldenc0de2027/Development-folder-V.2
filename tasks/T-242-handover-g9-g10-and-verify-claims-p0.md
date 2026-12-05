# T-242 — Убрать самовыставление G9/G10 при экспорте и ужесточить VerifyClaims (DF-01, DF-02)

Статус: in_progress

## Зона файлов

- `scripts/lib/ProjectHandover.psm1`
- `scripts/df.ps1`
- `tests/df-handover-regressions.ps1`
- `tasks/T-242-handover-g9-g10-and-verify-claims-p0.md`

## Приёмка

- DF-01: Экспорт df handover (ProjectHandover.psm1:1182-1231) создаёт G9/G10 только со статусами DRAFT_PENDING_G9_REVIEW / PENDING_G10_SIGNATURE и UNVERIFIED_DURING_EXPORT / NOT_VERIFIED_BY_EXPORT; константы '0' открытых дефектов, AUTHORIZED_FOR_G10_SUBMISSION и утверждение о пройденном VerifyClaims при экспорте полностью удалены.
- DF-01: Ошибка подписи или постобработки не оставляет утверждённых G9/G10 статусов в выходном каталоге.
- DF-02: Test-DfDeliveryClaimsGuard (ProjectHandover.psm1:1338-1429) и df.ps1:1820-1836 требуют schemaVersion=2 (в строгом/клиентском режиме), точные 40-hex expectedCommitSha==reportedCommitSha, точные 64-hex testedPackageSha256==artifactPackageSha256 (и сверку с реальным потоковым SHA-256 при передаче ArchivePath).
- DF-02: g7Merged и releaseAuthorizedG9 по умолчанию $false; требуется непустой requiredCheckIds (нельзя выводить список ожидаемых проверок только из переданных checks), зачитывается только канонический статус PASS (неизвестные/пустые/skipped/pending блокируют).
- DF-02: Каждый waiver обязан быть объектом { defectId, author, role, reason, approvedAt, expiresAt, artifactSha256 } с проверкой роли (owner/release-authority), неистёкшего срока expiresAt и привязки к artifactPackageSha256.
- TDD: Добавлены негативные регрессии в tests/df-handover-regressions.ps1 на пустой JSON, неизвестный статус проверки, несовпадающий/невалидный SHA, отсутствие проверки из requiredCheckIds, строковый/просроченный/чужой waiver и прерванный/неподписанный экспорт.

## TaskPacket

- req_id: DF-01, DF-02
- risk_profile: Full
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY

## Проверка в стенде

- Строгий CLI — `df handover -VerifyClaims -ClaimsJsonPath <json> [-ArchivePath <zip>]`. Для клиентского и строгого режима модуля требуется целое `schemaVersion: 2`. Каждая обязательная проверка указывает `id`, `status` и `commitSha`.
- Целевая команда `pwsh -NoLogo -NoProfile -File tests/df-handover-regressions.ps1` завершилась с exit 0, 91 PASS во временном каталоге среды. Песочница не разрешила создать фикстуру в выделенном TempRoot.
- Базовый SHA по карточке — `f63b4d7b31325d64aa601be1527aeba4439c1ce6`. Подробности в `HAND-IN-REPORT.md`.
