# T-267 — Двусторонняя эволюция Эталона, ECDSA-подписи, Control Center fix, LPT CI и релиз 1.0.0-v3.21

Статус: done

## Цель

Расширить контур `df template` двусторонним обновлением рабочих копий из Эталона (`df template check-updates`, `upgrade`, `rollback` с 3-way conflict detection и локальным rollback-снимком), добавить криптографическую подпись ECDSA P-256 и пиннинг ключей в `df template export` / `inbox import`, исправить проверку `kb_root` и добавить телеметрию `templateInbox` в `Control Center` (`mission-control.mjs`), оптимизировать `scripts/quality-gate.ps1` по LPT (slowest-first), синхронизировать БЗ `knowledge/records/project-map.md` и выпустить релизный срез `1.0.0-v3.21`.

## Зона файлов

- `CHANGELOG.md`
- `README.md`
- `config/capability-map.json`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/test/control-center.test.mjs`
- `docs/handoff.md`
- `docs/rules-coverage.md`
- `docs/studio-v3-guide.en.md`
- `docs/studio-v3-guide.ru.md`
- `knowledge/catalog.json`
- `knowledge/records/project-map.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/quality-gate.ps1`
- `spec/template-feedback.md`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tasks/INDEX.md`
- `tasks/T-267-template-upgrade-cc-fix-lpt-v321.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-template-feedback-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `tests/df-template-feedback-regressions.ps1` (`27 passed, 0 failed`) подтверждает `check-updates`, `upgrade` с rollback-снимком и fail-closed отказом `TEMPLATE_UPGRADE_CONFLICTS`, `rollback`, а также ECDSA P-256 подпись при `export` и пиннинг ключей (`PINNED_TRUSTED` / `SIGNING_FINGERPRINT_MISMATCH`) при `inbox import`.
- `npm --prefix control-center test` (`12 passed, 0 failed`) и `npm --prefix control-center run build` подтверждают корректную проверку `knowledge/catalog.json` + `rules/policy-lock.json` и телеметрию `templateInbox` / `TEMPLATE_INBOX_PENDING` в `mission-control.mjs`.
- `scripts/kb.ps1 check` (`integrity: pass`), `df task audit -Json` (`staleCount: 0`), `df doctor -Release -Json` (`status: pass`), `tests/df-cli-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1`, `tests/quality-gate-regressions.ps1` и полный `scripts/quality-gate.ps1` (LPT **31** сьют + `actionlint` + `gitleaks` + Control Center CI) пройдены с `QUALITY-GATE=PASS`.
