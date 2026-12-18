# T-419 — Wave 1 Honest Seams: P03 Tri-State UI, P04 KB Audience ACL & Pins, P05 G6/G9/G10 Readiness, P06-P07 Factory/UAT/CVE/pnpm

Статус: merged

## Зона файлов

- `tasks/T-419-wave1-honest-seams-p03-p04-p05-p06-p07.md`
- `tasks/INDEX.md`
- `config/project-profiles.json`
- `control-center/src/modules/fleet-cockpit.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/ui/views/exception-queue.mjs`
- `control-center/test/control-center.test.mjs`
- `scripts/df.ps1`
- `scripts/lib/OperatorDesk.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `tests/df-desk-checks.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-handover-regressions.ps1`

## Приёмка

- `P03 (F07 / A06)`: `computeHonestEta` возвращает `oarMeasured`/`oarMinutes=null`/`oarHealthy=null` без подстановки нуля; `deriveTaskLane` и `renderExceptionCockpitPanel` не маркируют `READY_FOR_CROSS_VENDOR_REVIEW` как `CROSS_VENDOR_REVIEW_PASSED`, не подставляют `Independently verified`/`Provider receipt` при отсутствии provenance (показывают `Unknown`) и рендерят `OAR: не измерено` (`control-center/test/control-center.test.mjs`).
- `P04 (F08 / A07-A08)`: `Invoke-DfDeskKbRecall` и `Invoke-DfDeskDispatch` передают эффективную роль получателя (`CallerRole`) и `AllowRestricted` в SQL ACL `KbIndex.psm1` до сборки контекста (без утечки ID/заголовков недоступных записей в пакеты и карточки Exchange) и безусловно перепроверяют `PinnedSharedHashes` даже вне top-k (`tests/df-desk-checks.ps1`).
- `P05 (F03 / A16-A17)`: `Test-DfDeliveryClaimsGuard` возвращает структурированный `deliveryReadiness` (`diagnosticVerified`, `releaseEligible`, `customerAccepted`, `nextRequiredGate`) и блокирует `G10` без верифицированного `G9` (`CLAIMS_G9_REQUIRED_BEFORE_G10`) (`tests/df-handover-regressions.ps1`).
- `P06 & P07 (F04-F06 / A11-A15)`: `ProjectFactory.psm1` использует именованные поля `$starterChecks` (чистые `test_id` во всех 9 профилях), тегирует `@NFR-001` и выводит согласованный порог `Blocked CVE Severity (blockAtOrAbove)`; `config/project-profiles.json` закрепляет `blockAtOrAbove`, `unknownSeverityPolicy=block` и `pnpm=10.16` для `ts-web`; `df new` поддерживает `-CiMode`; `New-DfUatScript` разделяет `Requirements Defined/Linked/Executed/Accepted`, наследует Feature-теги, фиксирует неподдержанный синтаксис и помечает клиентский акт гейтом `G10` (`tests/df-factory-regressions.ps1`, `tests/df-handover-regressions.ps1`).
- Подтверждено локально в `.worktrees/T-419`: `control-center` (`ds:generate`, `ds:check`, `build`, `npm test` 238/238), `df-desk-checks.ps1`, `df-factory-regressions.ps1`, `df-handover-regressions.ps1`, `df-deps-regressions.ps1`, `quality-gate.ps1`, `verify-task-scope.ps1 -TaskId T-419` и `task-worktree-audit.ps1 -Mode Audit`.
