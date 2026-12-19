# T-442 — Trivy UI/DB, kb promote UI, ADR-01/M1 helpers, MC status, and T-008/009/031/032 acceptance

Статус: merged

## Зона файлов

- `tasks/T-442-trivy-ui-promote-eval-helpers-and-audit-clean.md`
- `tasks/T-008-audit-remediation.md`
- `tasks/T-009-research-second-brain-and-agent-workflow.md`
- `tasks/T-031-kb-compact-search.md`
- `tasks/T-032-kb-collection-id.md`
- `tasks/INDEX.md`
- `scripts/m1-pilot-log.mjs`
- `scripts/record-adr01-eval.ps1`
- `docs/adr01-m1-pilot-runbook.md`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/test/shared-kb-vault.test.mjs`

## Приёмка

- `scripts/m1-pilot-log.mjs` и `scripts/record-adr01-eval.ps1`: реальные CLI-утилиты ведения обезличенных журналов `M1` и `ADR-01` вне Git (с проверкой порогов `6` пар / `n=15/30`, без синтетической подгонки).
- `mission-control.mjs` + `operations-views.mjs`: индикатор `Supply-Chain (Trivy / Syft / DB)` и бейдж свежести последнего бэкапа.
- `spec-gate-security.mjs` + `engineering-views.mjs` + `app-click-handler.mjs`: чекбокс `CVE (Trivy offline)` (`-ScanVulnerabilities`).
- `knowledge-base.mjs` + `engineering-views.mjs` + `app-click-handler.mjs`: UI и action `promote` (`dry-run` и отправка в `inbox`).
- Исторические карточки `T-008`, `T-009`, `T-031`, `T-032` дополнены фактическим разделом `## Приёмка` (`df task audit`: `missingAcceptanceCount: 0`).
- Все код-файлы `< 1500` LOC, `AT-DS-11` green, все тесты `control-center` / `quality-gate` зелёные.
