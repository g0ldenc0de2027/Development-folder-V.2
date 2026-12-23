# T-519 — SSOT, Kernel Primitives Wiring, Task Cards & CLI Help Hygiene

Статус: done

## Зона файлов

- `README.md`
- `config/audit-registry.json`
- `control-center/src/core/platform-adapters.mjs`
- `scripts/df.ps1`
- `scripts/lib/DfCliHelpers.psm1`
- `tasks/INDEX.md`
- `tasks/T-460-outbox-cli.md`
- `tasks/T-466-studio-merge-result.md`
- `tasks/T-467-review-card.md`
- `tasks/T-470-ci-recovery.md`
- `tasks/T-472-skills-rules.md`
- `tasks/T-473-ticket-integrity.md`
- `tasks/T-474-verified-runs.md`
- `tasks/T-475-studio-input.md`
- `tasks/T-476-local-session.md`
- `tasks/T-478-node-ci.md`
- `tasks/T-479-linux-image.md`
- `tasks/T-480-ubuntu-worker.md`
- `tasks/T-482-center-sync.md`
- `tasks/T-483-offline-cleanup.md`
- `tasks/T-484-offline-layout.md`
- `tasks/T-485-arbiter-core-integrity.md`
- `tasks/T-486-backup-template-integrity.md`
- `tasks/T-487-desk-workflow-mcp-security.md`
- `tasks/T-488-eval-pilot-calibration.md`
- `tasks/T-489-cc-portfolio-viewer-hardening.md`
- `tasks/T-505-cc-resilience-auth-ssot-v21-wiring.md`
- `tasks/T-509-core-design-studio-hardening-rollup.md`
- `tasks/T-510-local-ci-studio-offline-rollup.md`
- `tasks/T-511-audit-remediation-waves-rollup.md`
- `tasks/T-512-local-kb-second-brain-memory.md`
- `tasks/T-513-fleet-telemetry-executive-cockpit.md`
- `tasks/T-519-ssot-primitives-taskcards-hygiene.md`
- `tests/df-cli-regressions.ps1`

## Критерии приёмки
- `M-P1-07`: `control-center/src/core/platform-adapters.mjs` импортирует и делегирует `validateEnvAllowlist` и `validateCmdArgv` из `kernel-primitives.mjs` без импорта `node:*` в браузерный UI.
- `M-P1-14` / `WBD-003` / `WBD-004` / `MMO-005`: `Get-DfTaskCardStatus` поддерживает YAML frontmatter `status:` как fallback; обновлены ровно 22 явные карточки (`in_progress -> done`), добавлены критерии приёмки в `T-505`/`T-509`, пересобран `tasks/INDEX.md`; `df task audit` проходит без ошибок.
- `M-P1-13`: `config/audit-registry.json` обновлён (`updatedAtUtc`, `preflight.checkedAtUtc`, `repoCommits`, `worktreeCount`), `verify-audit-registry.ps1` зелёный.
- `MMO-004`: `README.md:5` отражает фактические `38` параллельных CI-сьютов.
- `ANT-007`: `df new --help` возвращает справку, а `DF_UNKNOWN_OPTION` содержит подсказку использования.
