# T-251 — Сквозной black-box E2E тест жизненного цикла Lite и Quickstart Lite (DF-30, DF-32)

Статус: in_progress

## Зона файлов

- `tests/df-e2e-blackbox-regressions.ps1`
- `scripts/quality-gate.ps1`
- `tests/quality-gate-regressions.ps1`
- `README.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `scripts/lib/KbIndex.psm1`
- `tests/kb2-regressions.ps1`
- `tasks/T-251-e2e-blackbox-lite-lifecycle.md`

## Приёмка

- DF-30 (Quickstart Lite): в `README.md`, `docs/studio-v3-guide.ru.md` и `docs/studio-v3-guide.en.md` добавлен сквозной сценарий первого запуска `Lite` («требования → API → тест → ZIP → Clean-Room UAT verify», с промежуточными шагами `fr-001.feature` и `traceability.csv`) без утечек путей хоста и личных email, с сохранением LF UTF-8 no-BOM и паритета по Правилу 16.
- DF-32 (Black-box E2E): создан `tests/df-e2e-blackbox-regressions.ps1` (изолированный по `GIT_*`), проверяющий полный цикл: `df new` (`Lite/C1`, `go-service,ts-web`) -> `df gate -Spec/-Intake (AUTO_PROCEED)/-Contract` -> fail-closed `SpecConverge` (`EVIDENCE_PENDING`) -> `df spec scaffold-tests` -> `df gate -Oracle -Strict` -> TDD red (`TODO`) -> реальный запуск `go test ./...` и `node` -> `SpecConverge -Strict` PASS -> clean-room `Export-DfHandoverPack` (грязные файлы отсечены, подпись ECDSA `PINNED_TRUSTED`, `deployed=false`, `uatPassed=false`) -> реальный запуск `go test ./...` и `node` прямо из распакованного ZIP -> исключение исходников в `SaaS` (`CLEANROOM_SAAS_SOURCE_LEAK` на утечке) -> отказ на битом ZIP.
- Подключён `tests/df-e2e-blackbox-regressions.ps1` в `scripts/quality-gate.ps1` с обновлением `$expectedGateScriptSha256` в `tests/quality-gate-regressions.ps1`.
- Dual-KB Schema-2 federation compatibility (`KbIndex.psm1`, `tests/kb2-regressions.ps1`): `Read-KbCatalogNormalized` определяет `hasExplicitRecordAcl`, а `Search-KbFederated` корректно работает с коллекционной общей БЗ на `schemaVersion: 2` без per-record ACL-полей (после миграции `Knowledge_Base` PR #50), сохраняя строгую per-record ACL-изоляцию при наличии явных ACL-полей.

## TaskPacket

- req_id: DF-30, DF-32
- risk_profile: Standard
- max_steps: 35
- max_retries: 2
- max_rework: 2
- wall_clock_min: 40
- autonomy_level: A1
- egress_mode: DENY
