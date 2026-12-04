# T-228 — Фиксы по итогам пилота V3.14 (`SpecConverge ev_sha`, исключение `temp` в бэкапах и урок БЗ)

Статус: done

## Зона файлов

- `tasks/T-228-dogfooding-fixes-and-kb-lessons.md`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/StudioBackup.psm1`
- `tests/df-spec-checks.ps1`
- `tests/df-backup-regressions.ps1`
- `knowledge/records/v314-lifecycle-and-dogfooding-lessons.md`
- `knowledge/catalog.json`

## TaskPacket

- **req_id:** FR-228
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 40
- **max_retries:** 2
- **budget_usd:** 3.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- В `scripts/lib/SpecEngine.psm1` (`Invoke-DfSpecConverge`) дифф `$evSha..HEAD` исключает саму запись доказательства `plan/traceability.csv` (`$traceLoc.RelPath`), поэтому фиксация `ev_sha` отдельным коммитом не вызывает ложный `SPEC_CHANGED_SINCE_EV`, сохраняя детектирование `SPEC_CHANGED_SINCE_EV` при изменении `spec/*` и `EV_SHA_DRIFT` при изменении прочих файлов.
- В `scripts/lib/StudioBackup.psm1` каталог `temp` добавлен в `$script:BackupSkipDirs`, чтобы черновые временные каталоги (вкл. внешние `ExtraPaths/temp`) не раздували архив бэкапа.
- Оба сценария покрыты регрессиями в `tests/df-spec-checks.ps1` и `tests/df-backup-regressions.ps1`.
- Добавлена санитизированная каноническая запись `v314-lifecycle-and-dogfooding-lessons` (`accepted`, Schema 1) в `knowledge/records/` и `knowledge/catalog.json` без путей хоста и email.
