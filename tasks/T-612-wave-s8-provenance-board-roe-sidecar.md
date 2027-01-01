# T-612: Wave S8 — Telemetry Provenance, Accessible Board, Offline Catalog/RoE & Sidecar Security

- **Статус**: done
- **Ветка**: `task/T-612-wave-s8-provenance-board-roe-sidecar`
- **Журнал**: закрывает `IMP-0101` (P2), `IMP-0239` (P2), `IMP-0244` (P2), `IMP-0245` (P2).

## Цель
1. **`IMP-0101`**: Pure L1a `control-center/src/core/telemetry-provenance.mjs` (4-уровневая достоверность `official|unofficial|computed|manual`, `evaluateFailSoftUnofficialQuota`, `computeOffPeakSchedulingHint` для DeepSeek `16:30–00:30 UTC` / GLM `18:00–02:00 UTC` с приоритетом подписок перед API). Подключено в `telemetry-collector.mjs` (+2 LOC) и `fleet-models.mjs`.
2. **`IMP-0239`**: Pure L1a `control-center/src/core/statusline-board.mjs` (`stripAnsiControls`, strict mode allowlist, `NO_COLOR`, сохранение unpriced как `null -> N/A`, ASCII gain bar). Обновлены `swarm-board.mjs`, `fleet-analytics.mjs`, `operations-views.mjs`: ноль эмодзи (`dfIcon(...)` SVG), `aria-pressed`, keyboard tooltip (`role="tooltip"`), баннер `ledgerReadFailed` (`role="alert"`), честное отображение `N/A (unpriced)` и бейдж provenance.
3. **`IMP-0244`**: Pure L1a `control-center/src/core/catalog-roe-policy.mjs` (блок приватных префиксов `auth/|subscription/|admin/|runyour/`, проверка SHA-256 `upstream.lock.json`, review-only diff `relTol=1e-12`, deny-first RoE со снятием завершающей точки DNS, строгой компиляцией regex и пустым `,` allowlist, allowlist на standalone плагинах). Подключено в `fleet-models.mjs`, `skill-quarantine.mjs`, `tool-auth-policy.mjs`.
4. **`IMP-0245`**: `local-session-security.mjs` (`STRICT_SIDECAR_CSP`, `MAX_SIDECAR_STREAM_BYTES = 16 MiB`, `validateSidecarBootstrapSecret` против утечки в `argv`, `validateSidecarFetchPolicy`, `verifySignedUpdaterManifest`), `backup-folder.mjs` (`planBackupBeforePurgeUninstall`, `writeEnvFileAtomic0600`), `styles.css` (solid-fallback glass для `prefers-reduced-transparency` / `prefers-contrast` / `forced-colors` + `.df-skeleton`). Подключено в `desktop/src/main.mjs` и `backup-handover.mjs`.

## Зона файлов
- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/telemetry-provenance.mjs`
- `control-center/src/core/statusline-board.mjs`
- `control-center/src/core/catalog-roe-policy.mjs`
- `control-center/src/core/local-session-security.mjs`
- `control-center/src/core/backup-folder.mjs`
- `control-center/src/core/telemetry-collector.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/src/modules/skill-quarantine.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/swarm-board.mjs`
- `control-center/src/ui/views/fleet-analytics.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `desktop/src/main.mjs`
- `control-center/test/t612-wave-s8-provenance-board-roe-sidecar.test.mjs`
- `tasks/T-612-wave-s8-provenance-board-roe-sidecar.md`
- `tasks/INDEX.md`

## Верификация
- `ds:check && ds:audit` (`10.0/10 PREMIUM`), `build`, `control-center` / `orchestrator` / `desktop` tests
- `verify-layer-boundaries.mjs`, `verify-no-shelfware.mjs`, `df-defect-immunity.mjs`, `verify-architecture-budget.ps1`
- Cross-family RO review: Codex CLI (`gpt-6.3-astra`, `low`)
