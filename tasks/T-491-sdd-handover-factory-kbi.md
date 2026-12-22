# T-491 — Harden Handover, SDD/Intake/Lifecycle, Factory templates, and KB PDF ingest (C01-C09, HND-01, KBI-01)

Статус: done

## Зона файлов

- `scripts/lib/HandoverGuards.ps1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/KbIngest.psm1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/SpecIntakeContract.ps1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/ProjectFactoryTemplates.ps1`
- `tests/df-t491-sdd-handover-factory-kbi-checks.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tasks/T-491-sdd-handover-factory-kbi.md`

## Приёмка

- C01: `HandoverGuards.ps1` возвращает структурированный `fail` на отсутствующий/повреждённый JSON `G9`/`G10`; `-ClientContour` требует подписанные approvals даже при опущенном `requireSignedApprovals`; запрещена самоподпись `G10` владельцем; несовпадение `expectedCommitSha` ставит `policyBound = $false`.
- C02: `SpecEngine.psm1` требует `req_id` и `test_id` в плоских отчётах, отклоняет batch с верхнеуровневым `status != PASS`, не увеличивает `verifiedEvidenceReports` при отсутствующем/пустом тестовом файле.
- C03: `SpecIntakeContract.ps1` отклоняет `Pending.`, `_TBD_`, `**TBD**`, `N/A (   )` нормализацией; отсутствие обязательных ловушек `Standard`/`Full` даёт `ERROR` и без `-Strict`.
- C04: `Invoke-DfContractAudit` проверяет RFC 9457 на ответах операций (с резолвингом `$ref`), не засчитывая неиспользуемый `components.responses.Problem`.
- C05: `Get-DfLifecycleStatus` валидирует и применяет `gateProfile` (`internal`/`client`) и `requiredGates` (`G4,G7,G6` / `G4,G7,G9,G10`), сохраняя совместимость legacy-файлов без этих полей.
- C06: `src/app.py` в шаблоне использует `sqlite3` вместо RAM-списков (переживает перезапуск без дублей и коллизии ID); `contracts/openapi.yaml` ссылается на `Problem` из `/health` и описывает `/api/requests` и `/api/requests/export`.
- C07: `rust-service`, `docker-infra`, `db-stack` имеют реальные тестовые файлы в `tests/` (`tests/health.rs`, `tests/test_compose.ps1`, `tests/test_data_compose.ps1`), и `rust-service` выпускает минимальный `Cargo.lock` для `--locked`.
- C08: CSV-экспорт `export_requests` в `src/app.py` нейтрализует формулы (`=`, `+`, `-`, `@`, `\t`, `\r`) префиксом `'`, сохраняя обычные строки.
- C09: сбои `dna-compiler.mjs` и `icons.mjs` в `ProjectFactoryTemplates.ps1` приводят к явным ошибкам (`FACTORY_DNA_COMPILER_*`, `FACTORY_ICONS_*`) вместо тихого пропуска.
- HND-01: `Assert-HandoverLocalPath` отвергает symlink/reparse points; `git-tree` SBOM индексирует вложенные `package.json`.
- KBI-01: `KbIngest.psm1` обрабатывает CR-only `stream\r`, multi-filter потоки (fail-closed) и сканирует распакованные потоки на активный контент PDF.
- Все изменённые `.psm1`/`.ps1` файлы остаются строго `<= 1500 LOC`.
- Проверки: `df-handover-regressions.ps1`, `df-spec-checks.ps1`, `df-factory-regressions.ps1`, `df-factory-ci-checks.ps1`, `df-ingest-checks.ps1`, `df-e2e-blackbox-regressions.ps1`, `df-architecture-checks.ps1`, LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
