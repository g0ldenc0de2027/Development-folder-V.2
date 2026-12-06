# T-265 — RULES 0.5.1, GOV-COVERAGE и выпуск релиза 1.0.0-v3.19

Статус: done

## Цель

Синхронно выпустить канон `RULES 0.5.1` в `KB` и `Development folder V.2`, вынести оперативную карту покрытия из `rules/COVERAGE.md` в `docs/rules-coverage.md` (`GOV-COVERAGE`), перевыпустить `rules/policy-lock.json` для точного 8-файлового пакета (`policyDrift: false`), завершить волны премиум-укрепления и подготовить релизный срез `1.0.0-v3.19`.

## Зона файлов

- `CHANGELOG.md`
- `README.md`
- `config/capability-map.json`
- `control-center/src/modules/queue-workbenches.mjs`
- `docs/handoff.md`
- `docs/local-knowledge.md`
- `docs/rules-coverage.md`
- `rules/COVERAGE.md`
- `rules/RULES.md`
- `rules/modules/01-knowledge-and-calibration.md`
- `rules/modules/02-spec-and-quality.md`
- `rules/modules/03-agents-and-workspace.md`
- `rules/modules/04-git-and-release.md`
- `rules/modules/05-security.md`
- `rules/modules/06-ui-i18n-help.md`
- `rules/modules/07-research-and-decisions.md`
- `rules/policy-lock.json`
- `scripts/df.ps1`
- `scripts/kb.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/StudioWorkflow.psm1`
- `spec/local-knowledge.md`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tasks/INDEX.md`
- `tasks/T-265-rules-051-and-release-v319.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/kb-regressions.ps1`

## Приёмка

- `KB` (`g0ldenc0de2027/Knowledge_Base`) обновлён до канона `RULES 0.5.1` с `docs/rules-coverage.md` и зелёным `knowledge-quality` CI (`PR #52`, `4c65385`).
- `scripts/kb.ps1 check` подтверждает `integrity: pass`, `rulesFiles: 8`; `scripts/kb.ps1 doctor` и `df doctor -Release -Json` подтверждают `sharedStatus: current` и `policyDrift: false`.
- Версия `1.0.0-v3.19` синхронизирована в CLI, `df-mcp`, `config/capability-map.json`, `Control Center`, `CHANGELOG.md`, `README.md`, спецификациях, документации и регрессионных тестах.
- `tests/kb-regressions.ps1` (`101 passed`), `tests/df-cli-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1`, `npm --prefix control-center test` и `scripts/quality-gate.ps1` (`30/30`) пройдены с `QUALITY-GATE=PASS`.
