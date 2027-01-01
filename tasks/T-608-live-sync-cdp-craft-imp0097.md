# T-608 — Live Deploy Parity, CDP Visual Gate Fixes, Deep Links & IMP-0097 Guards

Статус: done
- **Ветка**: `task/T-608-live-sync-cdp-craft-imp0097`
- **Цель**:
  1. Устранить реальные блокеры live Google Chrome CDP Visual Gate v2 (`VG2-HERO-NO-H1`, `VG2-QTR-FLAT`, `VG2-MOBILE-TAP`) в boot/error оболочках `app.html` и `token-watch.html` (семантический `<h1>` на токене `--df-type-h1-size`, touch-target `>= 44px` на `<= 480px`).
  2. Добавить deep links (`?tab=` / `#tab=` с валидацией и `hashchange`) и visibility-aware polling в `app.mjs` / `app-helpers.mjs` / `token-watch-app.mjs`.
  3. Реализовать `IMP-0097` (P1): A2A hop-count loop guard (`max_hops=4`, `A2A_LOOP_HALTED`, `P0`) и проверку JSON/NDJSON soft-error даже при exit code `0` в `control-center/src/core/fleet-prompt-runner.mjs`, а также `AGENTS.md <= 24000` байт guard в `control-center/src/modules/spec-gate-security.mjs` с выводом в живую сводку.
  4. Добавить регрессионный набор `control-center/test/t608-craft-cdp-a2a-guards.test.mjs` и подключить его в `control-center/package.json`.
  5. Устранить реальный сбой `undici: bad port` на Windows (где динамический диапазон TCP начинается с `1024`) через `listenAvoidingBadPorts` в `desktop/src/desktop-extras.mjs`.

## Зона файлов

- `control-center/package.json`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/ui/app-helpers.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/template.html`
- `control-center/src/ui/token-watch-app.mjs`
- `control-center/src/ui/token-watch-template.html`
- `control-center/src/ui/token-watch.css`
- `control-center/test/t605-wave-s2-ntfs-cdp-a11y.test.mjs`
- `control-center/test/t608-craft-cdp-a2a-guards.test.mjs`
- `desktop/src/desktop-extras.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-608-live-sync-cdp-craft-imp0097.md`

## Проверка

- `npm --prefix control-center run ds:check` — PASS (6 файлов, 349 токенов, 114 контрастных пар, 18 схем).
- `npm --prefix control-center run ds:audit` — PASS (**10.0/10 PREMIUM**, blockers: 0).
- `npm --prefix control-center run build` — PASS (`dist/app.html` 1331 KB, `dist/token-watch.html` 389 KB).
- Live Google Chrome CDP Visual Gate v2 (`runCdpVisualGate`, `matrixMode: 'quick'`, `surfaceMode: 'operate'`) — PASS (`ok: true`, `blockersCount: 0` на `dist/app.html` и `dist/token-watch.html`).
- `node --test control-center/test/t608-craft-cdp-a2a-guards.test.mjs control-center/test/contract-schema-parity.test.mjs` — PASS, 12/12 (включая `DF_CONTROL_V2_ROOT` guard).
- `node --test control-center/test/t605-wave-s2-ntfs-cdp-a11y.test.mjs` — PASS, 5/5 (исправлены 3 staging-пути `CC_ROOT` для `install-control-center.ps1`).
- `node --test control-center/test/wave2-live-dispatch.test.mjs` — PASS.
- `npm --prefix control-center test` — PASS, 692/693 до правки `DF_CONTROL_V2_ROOT` (единственное падение — `contract-schema-parity.test.mjs`, устранено и перепроверено 12/12).
- `npm --prefix desktop test` — PASS, 31/31 (устранён реальный сбой `undici: bad port` на Windows через `listenAvoidingBadPorts` в `desktop/src/desktop-extras.mjs`, включая порт `6679`).
- `npm --prefix orchestrator test` — PASS, 152/152.
- `pwsh -NoProfile -File scripts/verify-anti-fake-green.ps1 -ScanRepoDefaults -IncludeStyleRules -Mode Block` — PASS (412 файлов, 0 findings).
- `pwsh -NoProfile -File scripts/verify-audit-registry.ps1` — PASS (12 классов, 30 дефектов, 0 предупреждений).
- `node scripts/verify-no-shelfware.mjs --repo-root .` — PASS (367/367 live, 0 unwired).
- `node scripts/df-defect-immunity.mjs --repo-root . --mode block --active-task T-608` — PASS (7 правил, 0 findings).
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block` — PASS (169 файлов, 0 regressions).
- Cross-family read-only review (Codex `gpt-6.3-astra`, раунды 1–4): все P1/P2 замечания устранены (`sanitizeSoftErrorCode`, `hopCount`/`nextHopCount` в `ai-dialog.mjs`, terminal NDJSON `result`/`errors[]` и untyped failure branch, `error: {}` non-empty check, mode-only deep link + `hashchange`, `AGENTS.md` alert branching by code); финальный вердикт — `PASS: 0 blocking findings`.
