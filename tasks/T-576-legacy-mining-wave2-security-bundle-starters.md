# T-576 — Legacy Mining Wave 2 (Git Bundle & Release Policy, SAST Canaries, Security Watch & 10-Locale Starters)

- **Статус**: `done`
- **Ветка**: `task/T-576-legacy-mining-wave2-security-bundle-starters`
- **Цель**: Забрать все оставшиеся уникальные механизмы из `!_Development_Original_ЭТАЛОН` (`IMP-0103`, `IMP-0104`, `IMP-0105`, `IMP-0106`) и интегрировать их нативно в DF V.2 без дублирования уже существующих подсистем и без shelfware.

## Зона файлов

- `tasks/T-576-legacy-mining-wave2-security-bundle-starters.md`
- `tasks/INDEX.md`
- `config/sast-rules.yaml`
- `scripts/lib/GitBundleAndRelease.psm1`
- `scripts/verify-sast-canaries.ps1`
- `scripts/security-watch.ps1`
- `scripts/lib/ProjectFactoryTemplates.ps1`
- `scripts/df.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `tests/t576-legacy-mining-wave2-checks.ps1`
- `tests/df-cli-regressions.ps1`

## Критерии приёмки

- [x] `scripts/lib/GitBundleAndRelease.psm1`: `Invoke-IsolatedGit` (с изоляцией `GIT_CONFIG_GLOBAL`/`core.fsmonitor`/`core.hooksPath`), `Assert-NoReparsePointPath`, `Invoke-DfGitBundleBackup` (`-TestRestore`, `fsck --full --strict`, `-Keep`, MAX_PATH short verify path, OS `.lock`, проверка `--show-toplevel`, ownership-pruning по namespace), unbounded ASCII decimal `Test-DfSemVer` / `Compare-DfSemVer`, и `Test-DfReleasePushPolicy` (no embedded creds, exact single URL match).
- [x] `config/sast-rules.yaml` + `scripts/verify-sast-canaries.ps1`: 5-language SAST rule set (`typescript`, `python`, `go`, `java`, `csharp`, `eval($DATA, ...)`, `new SqlCommand($Q, ...)`), 10 vulnerable/safe canary pairs, поблочная валидация правил и защита предков `TempRoot` + live `semgrep` с точной проверкой `check_id` и exit code `1`.
- [x] `scripts/security-watch.ps1`: SHA-256 реестр одобрений с эксклюзивной блокировкой `.approved-projects.lock`, защита от reparse points, запрет `-DryRun` с мутациями реестра, честный статус `approved_hash_verified`, ненулевой выход при `discoveryWarnings > 0`, `[AllowEmptyCollection()]` в `Compare-SecurityWatchBaseline` и экранированные `Project-<16hex>` отчёты.
- [x] `scripts/lib/ProjectFactoryTemplates.ps1`: 10-locale `src/i18n.ts` (`ru`, `en`, `de`, `fr`, `es`, `it`, `pt`, `zh`, `ja`, `ar` w/ RTL) + `src/preferences.ts` для `ts-web`, и Windows toolchain hygiene `.env.example` (`GOTOOLCHAIN=local`, `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=0`, `DOTNET_NOLOGO=true`).
- [x] Live CLI wiring in `scripts/lib/DfCliCommands.ps1` (`df backup bundle`, `df gate -SastCanaries`, `df gate -ReleaseCheck`, `df gate -SecurityWatch`), zero shelfware (`321/321` live), LOC `1435` < `1500`.
- [x] End-to-end checks in `tests/t576-legacy-mining-wave2-checks.ps1` + smoke wiring in `tests/df-cli-regressions.ps1`; Codex RO cross-review clean; all V.2 gates green.

## Cross-Review (Codex CLI `gpt-6.3-astra`, RO)

Устранены все 22 находки P1/P2 (изоляция Git-конфига, `--show-toplevel`, ownership-pruning, уникальные `.partial.bundle`, `@(...)` массивы в `Compare-DfSemVer`, ASCII `[0-9]`, `-PreserveUserConfig` в `Test-DfReleasePushPolicy`, обязательные аргументы `gate -ReleaseCheck`, `LASTEXITCODE=0` + `exit 0` в `verify-sast-canaries.ps1`, проверка предков `TempRoot`, поблочная валидация правил и точный `check_id` / exit code `1` в `semgrep`, эксклюзивный `.approved-projects.lock`, запрет `-DryRun` на approve/revoke, честный `approved_hash_verified`, fail на `discoveryWarnings > 0`, `[AllowEmptyCollection()]` в `Compare-SecurityWatchBaseline`, санитизированный `METADATA_INVALID`).

## Верификация

- `tests/t576-legacy-mining-wave2-checks.ps1` → **6 passed, 0 failed**
- `tests/df-factory-regressions.ps1` → **PASS**
- `scripts/verify-tracked-eol.ps1` → **PASS**
- `scripts/quality-gate.ps1 -SkipRegressionSuites` → **`QUALITY-GATE=PASS`** (`GUARD-REACHABILITY=PASS`, `NO-SHELFWARE=PASS 321/321 live, 0 unwired`)
