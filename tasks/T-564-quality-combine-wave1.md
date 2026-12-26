# T-564 — DF Quality Combine Wave 1: Audit Analytics v2, SARIF 2.1.0, Redaction v2 & Journal Escalation

- **Статус**: `done`
- **Ветка**: `task/T-564-quality-combine-wave1`
- **Цель**: Построить фундамент доверия DF Quality Combine на базе находок `AUD-0003`: закрыть баги редакции секретов, честности дельты (`counts-only`, `FIXED/NOT_OBSERVED/OUT_OF_SCOPE/SCAN_FAILED`), коллизий fingerprint (`|` и `\`), порчи `sk-*` ID проектов, насыщения Health Score, добавить ненасыщаемую формулу v2 (`100*exp(-P/K)` с потолком при `P0>0`), 5 субиндексов, Counterfactuals, неизменяемый манифест аудита, экспорт SARIF 2.1.0, evidence-bound подавления (FP/Risk Accepted/Not Useful с TTL и `evidenceHash`), SLA/MTTR, `diff_audit_runs`, эскалацию `severity`/`L3` при дедупликации и `reconcile_ci_gate` для автозакрытия устаревших CI-находок.

## Зона файлов

- `tasks/T-564-quality-combine-wave1.md`
- `tasks/INDEX.md`
- `control-center/src/core/redaction.mjs`
- `control-center/src/core/audit-analytics-logic.mjs`
- `control-center/src/core/improvement-journal-store.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/test/audit-analytics.test.mjs`
- `control-center/test/improvement-journal.test.mjs`

## Критерии приёмки

- [x] `redaction.mjs` и `redactAuditText` маскируют `github_pat_`, `sk-proj-`, `hf_` и значения паролей/токенов в кавычках с пробелами; `projectId` (`sk-*`) и идентификаторы (`commitSha`, `runId`) не искажаются.
- [x] `audit-analytics-logic.mjs` остаётся строго pure L1a (`verify-layer-boundaries.mjs` PASS): `computeAuditHealthScoreV2`, `computeAuditSubIndices`, `computeCounterfactuals`, `deduplicateAuditFindings`, `evaluateAuditSlaMttr`, `applyActiveSuppressions`, `exportAuditSarif210` + `format: 'sarif'`.
- [x] `auditFingerprint` нормализует Windows-разделители и `./`, исключает коллизии `|` через JSON-кортеж и сохраняет пустую строку для анонимных находок (без коллапса в `||`).
- [x] `computeAuditDelta` не помечает прошлые находки как `fixed` при `counts-only` запуске и честно разделяет `closureStates` (`fixed`, `notObserved`, `outOfScope`, `scanFailed`) + `scopeComparable`.
- [x] Неразрушающая миграция `improvement-journal-store.mjs` добавляет `manifest_json`, v2-метрики, поля доказательств и таблицу `audit_suppressions` (TTL + `evidence_hash` + `revoked_at_utc`), `LIMIT` на `getAuditAnalytics`, `diffAuditRuns`, эскалацию `severity`/`autonomy_level` (`P3 → P0` включает `L3`) и `reconcileGreenCiGate` (не закрывает `L3`).
- [x] `improvement-journal.mjs` и `tool-auth-policy.mjs` подключают `diff_audit_runs`, `suppress_audit_finding`, `list_audit_suppressions`, `revoke_audit_suppression`, `reconcile_ci_gate`, `format: 'sarif'` и возвращают recoverable `AUDIT_PROJECT_NOT_FOUND` при явном неизвестном `projectId` в `export_audit_report`.
- [x] Red→Green тесты в `audit-analytics.test.mjs` и `improvement-journal.test.mjs`, `verify-layer-boundaries.mjs`, `verify-no-shelfware.mjs`, `ds:check`, `ds:audit`, `build`, `control-center` тесты, cross-review, pre-push и Hosted CI зелёные.
