# T-226 — Auto UAT, Release Notes, Clean-Room Handover Verify, 0-byte Fix & RETIRED Checklist

Статус: done

## Зона файлов

- `tasks/T-226-auto-uat-handover-cleanroom-and-retired.md`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-handover-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/project-viewer-regressions.ps1`

## TaskPacket

- **req_id:** FR-226
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 60
- **max_retries:** 3
- **budget_usd:** 5.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- Исправлен баг `[AllowEmptyCollection()]` на `[byte[]]$Bytes` в `Get-HandoverSha256Hex` и `Assert-HandoverNoSecrets` в `scripts/lib/ProjectHandover.psm1` + добавлена автономная проверка локального пути `Assert-HandoverLocalPath`.
- Реализованы и экспортированы `New-DfUatScript` (`UAT-SCRIPT.md` + `ACCEPTANCE-ACT.md`), `New-DfReleaseNotes` (`RELEASE-NOTES.md` по Conventional Commits) и `Test-DfCleanRoomHandover` («Развернуть без нас»: проверка ZipSlip, запрещённых файлов, `MANIFEST.sha256`, секретов, `sbom.cdx.json`, UAT/runbooks и подписи ECDSA P-256).
- Обновлён `Export-DfHandoverPack` и `HANDOVER-DOSSIER.md`: добавлены `-DeliveryMode CodeTransfer|SaaS`, `-IncludeUat`, `-IncludeReleaseNotes`, `-IncludeRetiredChecklist` (`RETIRED-CHECKLIST.md`), `-CleanRoomVerify`, 5-Block Handover + Gate G6 Go/No-Go и политика AI-артефактов.
- Проброшены новые опции в `df handover` (`scripts/df.ps1`, сохраняя 15 команд верхнего уровня) и MCP (`handover_preview` + новый read-only инструмент #27 `handover_cleanroom_verify` в `scripts/lib/DfMcp.psm1`).
- Обновлены регрессионные тесты и все проверки количества MCP-инструментов (`26 -> 27`).
