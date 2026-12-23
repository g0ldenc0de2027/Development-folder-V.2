---
id: T-511
title: Rollup audit remediation waves T-486..T-493 (8 PRs)
status: in_progress
owner: g0ldenc0de2027
---

## Цель
Консолидация 8 более старых Draft PR (`#433..#440` / `T-486..T-493`) поверх `main` (с `T-509`) при строгом сохранении инвариантов `T-504` (`df-mcp.ps1`), `T-505` (`registry.mjs` SSOT `tool-auth-policy.mjs` + `T-468` `checkSchemaPatterns`), `T-507` (`desktop/src/main.mjs` allowlist), `T-496` и бюджета `app.mjs < 1500 LOC`.

## Зона файлов
- `control-center/design-system/codemods.mjs`
- `control-center/design-system/color-math.mjs`
- `control-center/design-system/fsm.mjs`
- `control-center/design-system/portfolio-registry.mjs`
- `control-center/design-system/registry-templates.mjs`
- `control-center/design-system/rules-slop.mjs`
- `control-center/design-system/study.mjs`
- `control-center/design-system/synthesizer.mjs`
- `control-center/design-system/targets.mjs`
- `control-center/design-system/uispec-validator.mjs`
- `control-center/design-system/visual-gate.mjs`
- `control-center/src/core/project-viewer-bridge.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/project-analytics.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/test/audit-t489.test.mjs`
- `control-center/test/audit-t490.test.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `orchestrator/src/eval/paired-context-eval.mjs`
- `orchestrator/test/paired-context-eval.test.mjs`
- `scripts/build-desktop-installer.ps1`
- `scripts/df-mcp.ps1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/DepsVulnScanner.ps1`
- `scripts/lib/DesignEngine.psm1`
- `scripts/lib/DfCliHelpers.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `scripts/lib/HandoverGuards.ps1`
- `scripts/lib/KbIngest.psm1`
- `scripts/lib/OperatorDeskCore.ps1`
- `scripts/lib/OperatorDeskDispatch.ps1`
- `scripts/lib/OperatorDeskLifecycle.ps1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/ProjectFactoryTemplates.ps1`
- `scripts/lib/ProjectForecast.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/ProjectVelocity.psm1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/SpecIntakeContract.ps1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/StudioBackupHelpers.ps1`
- `scripts/lib/StudioProfile.psm1`
- `scripts/lib/StudioSigning.psm1`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/lib/TemplateUpgrade.ps1`
- `scripts/local-ci/controller.test.mjs`
- `scripts/local-ci/evidence.mjs`
- `scripts/m1-pilot-log.mjs`
- `scripts/project-viewer.html`
- `scripts/project-viewer.ps1`
- `scripts/record-adr01-eval.ps1`
- `scripts/studio-readiness.ps1`
- `scripts/verify-v2-readiness.ps1`
- `tasks/T-486-backup-template-integrity.md`
- `tasks/T-487-desk-workflow-mcp-security.md`
- `tasks/T-488-eval-pilot-calibration.md`
- `tasks/T-489-cc-portfolio-viewer-hardening.md`
- `tasks/T-490-design-system-hardening.md`
- `tasks/T-491-sdd-handover-factory-kbi.md`
- `tasks/T-492-ps-infra-hardening.md`
- `tasks/T-493-desktop-readiness-kb-evidence.md`
- `tasks/T-511-audit-remediation-waves-rollup.md`
- `tests/design-preview-contract.ps1`
- `tests/desktop-installer-checks.ps1`
- `tests/df-design-regressions.ps1`
- `tests/df-desk-checks.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-profile-regressions.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-t486-backup-template-checks.ps1`
- `tests/df-t487-desk-workflow-mcp-checks.ps1`
- `tests/df-t488-eval-pilot-checks.ps1`
- `tests/df-t489-cc-portfolio-viewer-checks.ps1`
- `tests/df-t490-design-system-checks.ps1`
- `tests/df-t491-sdd-handover-factory-kbi-checks.ps1`
- `tests/df-t492-ps-hardening-checks.ps1`
- `tests/df-t493-desktop-readiness-checks.ps1`
- `tests/df-template-feedback-regressions.ps1`
- `tests/project-forecast-regressions.ps1`
- `tests/project-velocity-regressions.ps1`
- `tests/project-viewer-regressions.ps1`

## Критерии приёмки
- Cross-vendor read-only review конфликтных ханков (`df-mcp.ps1`, `portfolio-registry.mjs`, `registry.mjs`, `desktop/src/main.mjs`) — PASS (DeepSeek Harness)
- `control-center` `npm run verify`, `desktop` `npm test`, `orchestrator` `npm test` (`109/109`) — PASS
- PS regression suites (`df-architecture-checks`, `df-mcp-regressions`, `df-t487`, `df-backup-regressions`, `df-handover-regressions`, `df-design-regressions`, `df-desk-checks`, `df-readiness-checks`, `df-ingest-checks`, `project-viewer-regressions`) — PASS
- Полный `verify-task-scope.ps1` и `quality-gate.ps1` — PASS
