# T-518 — UI, KB Cache, Desktop Hardening & Schema Alignment

Статус: done

## Зона файлов

- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/design-system-view.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/fleet-economics-panel.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `desktop/src/main.mjs`
- `contracts/design.uispec.v1.schema.json`
- `control-center/design-system/study.mjs`
- `control-center/design-system/dna-compiler.mjs`
- `scripts/lib/OperatorDeskCore.ps1`
- `control-center/test/shared-kb-vault.test.mjs`
- `control-center/test/design-system.test.mjs`
- `desktop/test/desktop.test.mjs`
- `tests/df-desk-checks.ps1`
- `tasks/T-518-ui-kb-desktop-schema-craft.md`

## Критерии приёмки
- `DSK-003`: `localBodyCache` validates `size`, `mtimeMs`, and `ino` on every hit and re-hashes/evicts on change.
- `DSK-005`: Desktop exposes `hostCapabilities`, UI disables unsupported KB actions, replaces empty Fleet hero, and notifies on unavailable tab redirects.
- `DSK-006`: `readBoundedTelemetryEvents` validates `logs` dir and `.jsonl` files via `validateSafeLocalDir` / `validateSafeLocalFile` + containment check.
- `DSK-009`: Escape & modal focus management cover `dsAdvisorModalOpen` and `sharedKbModalOpen`; modal boxes carry `role="dialog" aria-modal="true" tabindex="-1"`.
- `DSK-012`: Background dashboard polling sends `useCache: true`; `usage-economics.buildSnapshot` deduplicates concurrent requests and guards invalidations with generation counter.
- `DSK-013`: Initial dashboard load failure renders an error card with `retry-dashboard` action instead of infinite spinner.
- `KMI-005`..`KMI-007`: `design.uispec.v1`, `design.dna.v1` producers, and `OperatorDeskCore.ps1` validators match JSON Schema contracts.
