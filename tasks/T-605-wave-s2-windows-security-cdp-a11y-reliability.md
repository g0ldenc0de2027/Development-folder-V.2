# T-605 — Wave S2: Windows Security (NTFS DACL, Nonce-CSP, Installer Mutex), CDP Visual Gate v2, A11y & Broker/Vault Reliability

- **Статус**: done
- **Ветка**: `task/T-605-wave-s2-windows-security-cdp-a11y-reliability`
- **Цель**: Закрыть Wave S2 находки 7-ИИ A3-аудита (`DF-AUD-07`, `DF-AUD-14`, A3-04/05/06/08, `R-01..R-07`, замена POSIX `0o600` на NTFS DACL `icacls`, nonce-CSP без `'unsafe-inline'` в Desktop, проверка схемы в `openExternalLink`, именованный `Mutex` в `build-desktop-installer.ps1`).

## Зона файлов

- `control-center/design-system/cdp-visual-gate.mjs`
- `control-center/design-system/creative-studio-runner.mjs`
- `control-center/design-system/dna-compiler.mjs`
- `control-center/design-system/ntfs-acl.mjs`
- `control-center/design-system/portfolio-registry.mjs`
- `control-center/design-system/registry-templates.mjs`
- `control-center/design-system/video-shotcraft-runner.mjs`
- `control-center/design-system/visual-gate-v2-logic.mjs`
- `control-center/package.json`
- `control-center/src/core/code-graph-store.mjs`
- `control-center/src/core/platform-adapters.mjs`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/token-watch.mjs`
- `control-center/src/core/usage-receipts.mjs`
- `control-center/src/core/win-safe-io.mjs`
- `control-center/src/ui/app-helpers.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/transport.mjs`
- `control-center/src/ui/views/create-project-view.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/design-studio-v3-wave2.test.mjs`
- `control-center/test/t605-wave-s2-ntfs-cdp-a11y.test.mjs`
- `desktop/src/desktop-extras.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `orchestrator/src/adapters/credential-broker.mjs`
- `orchestrator/src/runtime/ntfs-acl.mjs`
- `orchestrator/src/telemetry/audit-tail.mjs`
- `orchestrator/src/verify/sealed-vault.mjs`
- `orchestrator/test/t605-wave-s2-broker-vault-acl.test.mjs`
- `scripts/build-desktop-installer.ps1`
- `tasks/INDEX.md`
- `tasks/T-605-wave-s2-windows-security-cdp-a11y-reliability.md`
- `tests/desktop-installer-checks.ps1`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix orchestrator test`
- `npm --prefix desktop test`
- `node scripts/df-defect-immunity.mjs --self-test && node scripts/df-defect-immunity.mjs --repo-root . --mode block --active-task T-605`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoProfile -File scripts/verify-architecture-budget.ps1`
- `pwsh -NoProfile -File tests/desktop-installer-checks.ps1`
- `git diff --check`
