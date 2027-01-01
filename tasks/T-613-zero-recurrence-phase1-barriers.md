# T-613: Zero-Recurrence DF v4 — Phase 1 Barriers, Debt Register, Live Canaries & Parallel Quality Gate

- **Статус**: done
- **Ветка**: `task/T-613-zero-recurrence-phase1-barriers`
- **База**: `main @ 2ac8e9108d664510fde0e71eb32e785b73d20f20`
- **Архитектурный план**: `Аудиты/ZERO_RECURRENCE_ARCHITECTURE_AND_PLAN_2027-01-01.md` (Фаза 1 ДО починки багов R0–R3).

## Цель
1. **Defect Immunity Engine v2 (`IMM-08..13`)**:
   - `scripts/lib/defect-immunity-v2.mjs` + `scripts/df-defect-immunity.mjs` (`schema: df-defect-immunity/v2`, `rulesChecked: 13`, `--mode block`, `--self-test` на 13 правил).
   - `scripts/verify-test-oracles.mjs`: фикс `ORACLE011` (`vm.runInContext` / `vm.runInNewContext` + локальный CJS `require('./...')`), обнуление `config/test-oracle-baseline.json` (`{}`).
   - `control-center/package.json`: `ds:audit` переведён на `--scan src/ui` (zero-exclusion).
   - `scripts/verify-targeted-mutation.mjs`: мутационный гейт `IMM-13` (`MIN_KILL_RATE_PCT = 75`) на 6 критичных владельцах состояния с non-regressing `floorKillRatePct` ratchet.
2. **Строго убывающий `config/remediation-debt-register.json`**:
   - Только известные на `2ac8e91` записи `IMP-0339..IMP-0358`, `0` допуска на новые `DEBT-*`, запрет повышения `maxEntries` и снижения `floorKillRatePct` через `scripts/verify-diff-checkwash.mjs`.
3. **Живые сквозные канарейки**:
   - `df orch canary` (`orchestrator/src/runtime/canary.mjs` + проводка в `cli.mjs`, `DfCliDeskOrch.ps1`, `df.ps1`): temp git repo → ARBITER SQLite WAL → `ExecutionIntent` → `CredentialBroker` → Win32 JobObject sandbox → atomic evidence → `IN_REVIEW` → `recordReview` → `git commit` → `verifyChain()`.
   - `scripts/verify-desktop-ui-live-canary.mjs`: живой `desktop/src/main.mjs` на `127.0.0.1:0`, auth-handshake, CSRF, `Host`-header rejection, nonce-CSP без `'unsafe-inline'`, `app_df_studio_mcp_action` с реальными `params`, проверка `DESKTOP_TOOL_NOT_ALLOWED`.
4. **Параллельный батч verify-гейтов, CI npm-кэш и новый DoD**:
   - `scripts/lib/QualityGateBatch.psm1` (`Invoke-VerifyGateBatch`, `Assert-AllPsTestsCovered`).
   - `scripts/quality-gate.ps1`: сокращён с `1225` до `1158` LOC (Subtraction Rule), удалён `PASS-PARTIAL` (`QUALITY-GATE=INCOMPLETE` + exit 1 в CI), добавлен `-DelegatedToCiShards`, явные проверки `$LASTEXITCODE` для `npm-lockfiles`/`npm-quarantine`, передача `--repo-root` в `verify-diff-checkwash.mjs`.
   - `.github/workflows/quality-gate.yml`: `-DelegatedToCiShards` + `NPM_CONFIG_CACHE` (без `actions/cache@*` из-за `config/github/actions-policy.json`).
   - `AGENTS.md` и `.github/pull_request_template.md`: Subtraction Rule (`> 1 100 LOC`), entry-point DoD для `IMP-*`, caller-graph кросс-ревью, 3-частный отчёт.

## Зона файлов
- `AGENTS.md`
- `.github/pull_request_template.md`
- `.github/workflows/quality-gate.yml`
- `config/remediation-debt-register.json`
- `config/test-oracle-baseline.json`
- `control-center/package.json`
- `control-center/test/design-system.test.mjs`
- `control-center/test/t600-ui-parity-guards.test.mjs`
- `control-center/test/t603-wave-s0-and-immunity.test.mjs`
- `control-center/test/t613-zero-recurrence-phase1-barriers.test.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/runtime/canary.mjs`
- `scripts/df-defect-immunity.mjs`
- `scripts/df.ps1`
- `scripts/github/install-portable-hooks.ps1`
- `scripts/lib/DfCliDeskOrch.ps1`
- `scripts/lib/QualityGateBatch.psm1`
- `scripts/lib/defect-immunity-v2.mjs`
- `scripts/quality-gate.ps1`
- `scripts/verify-desktop-ui-live-canary.mjs`
- `scripts/verify-diff-checkwash.mjs`
- `scripts/verify-staged-shift-left.mjs`
- `scripts/verify-targeted-mutation.mjs`
- `scripts/verify-test-oracles.mjs`
- `tasks/INDEX.md`
- `tasks/T-613-zero-recurrence-phase1-barriers.md`
- `tests/df-defect-immunity-checks.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/t595-cli-mcp-signing-checks.ps1`

## Верификация
- Баги R0–R3 в Фазе 1 НЕ исправлялись; фичевые волны S9–S11 заморожены.
- Все проверки Фазы 1 фиксируются в финальном отчёте с разделением: (1) проверено вживую, (2) статически, (3) не проверялось.
