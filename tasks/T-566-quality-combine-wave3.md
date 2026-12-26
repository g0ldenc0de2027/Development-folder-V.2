# T-566 — DF Quality Combine Wave 3: Remediation Factory, Hotspot Map & Design Studio v2 UI

- **Статус**: `done`
- **Ветка**: `task/T-566-quality-combine-wave3`
- **Цель**: Превратить статистику аудитов в рабочую фабрику исправлений: добавить pure-L1a движок `audit-remediation-logic.mjs` (CodeScene-style Hotspot Map `churn × blastRadius × auditDensity`, Auto-Wave Planner без пересечения файлов и зависимостей + Dry-Run Preview, `IMP ↔ PR ↔ AUD` trace links), read-only сборщик git-churn и рёбер `Code Graph`, безопасный `run_live_hygiene`, и полностью обновить UI `audit-analytics-view.mjs` по контракту DF Design Studio v2 (лаунчер `A1/A2/A3`, единая строка статуса, Hero KPI + 5 субиндексов + Counterfactuals, Diff любых 2 аудитов + квитанции доказательств, Vendor Precision Scoreboard + `Not Useful` с Undo-тостом, Hotspot Map + Auto-Wave Preview, Live Hygiene и `j`/`k` триаж с клавиатуры).

## Зона файлов

- `tasks/T-566-quality-combine-wave3.md`
- `tasks/INDEX.md`
- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/design-system/audit-analytics.uispec.json`
- `control-center/src/core/audit-remediation-logic.mjs`
- `control-center/src/core/audit-harvester.mjs`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/ui/views/audit-analytics-view.mjs`
- `control-center/src/ui/views/audit-analytics-actions.mjs`
- `control-center/src/ui/views/improvement-journal-view.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/test/audit-combine-wave3.test.mjs`

## Критерии приёмки

- [ ] `audit-remediation-logic.mjs` добавлен в `config/pure-l1a-manifest.json` и проходит `verify-layer-boundaries.mjs` (`0` нарушений): `computeHotspotMap`, `planRemediationWaves`, `buildAuditTraceLinks`.
- [ ] `audit-harvester.mjs` и `improvement-journal-store.mjs` реализуют `collectGitChurnMap` (санитизированный `GIT_*`, таймаут 5 с), `readCodeGraphEdgesReadOnly` (в одобренном шлюзе `node:sqlite`) и `runLiveHygiene`.
- [ ] `improvement-journal.mjs` и `tool-auth-policy.mjs` подключают `get_hotspot_map`, `plan_remediation_waves`, `get_audit_trace_links` (`public-read`) и `run_live_hygiene` (`authenticated-write`).
- [ ] UI проходит DF Design Studio v2: `audit-analytics.uispec.json` (`7/7 PASS`), `ds:check OK`, `ds:audit 10.0/10 [PREMIUM] (0 blockers)`, ноль inline `style=`, ноль эмодзи, только `dfIcon`, негативные сценарии (`ok: false` / `isError`) всегда показывают тост ошибки.
- [ ] `control-center/test/audit-combine-wave3.test.mjs` добавлен в `control-center/package.json` (`scripts.test`), `audit-analytics-actions.mjs` добавлен в `ds:audit`.
- [ ] Все тесты, `verify-layer-boundaries.mjs`, `verify-no-shelfware.mjs`, `ds:check`, `ds:audit`, `build`, cross-review Codex, pre-push и Hosted CI зелёные.
