# T-259 — Security hardening, PowerShell hygiene, and quality-gate upgrades

Статус: in_progress

## Зона файлов

- `tasks/T-259-security-gate-hygiene.md`
- `.editorconfig`
- `.gitattributes`
- `.gitignore`
- `config/agent-capabilities.json`
- `config/capability-map.json`
- `scripts/df-mcp.ps1`
- `scripts/github/configure-local.ps1`
- `scripts/github/verify-settings.ps1`
- `scripts/ide-cache.ps1`
- `scripts/invoke-git-maintenance.ps1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbIngest.psm1`
- `scripts/lib/ProjectCbrFx.psm1`
- `scripts/lib/ProjectCost.psm1`
- `scripts/lib/ProjectDecisionJournal.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/ProjectForecast.psm1`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/lib/ProjectPeriod.psm1`
- `scripts/lib/ProjectProgress.psm1`
- `scripts/lib/ProjectRemainingWork.psm1`
- `scripts/lib/ProjectVelocity.psm1`
- `scripts/lib/SpecEngine.psm1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/StudioProfile.psm1`
- `scripts/lib/StudioSigning.psm1`
- `scripts/lib/StudioWorkflow.psm1`
- `scripts/project-viewer.ps1`
- `scripts/quality-gate.ps1`
- `scripts/scan-git-objects.ps1`
- `scripts/task-worktree-audit.ps1`
- `scripts/verify-git-hook-context.ps1`
- `scripts/verify-git-identity.ps1`
- `scripts/verify-push-size.ps1`
- `scripts/verify-runtime.ps1`
- `scripts/verify-task-scope.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-e2e-blackbox-regressions.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-handover-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-profile-regressions.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-workflow-checks.ps1`
- `tests/git-fixture-temp.ps1`
- `tests/git-identity-regressions.ps1`
- `tests/git-object-secret-scan-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tests/pr-merge-result-regressions.ps1`
- `tests/project-cbr-fx-regressions.ps1`
- `tests/project-decision-journal-regressions.ps1`
- `tests/project-merge-history-regressions.ps1`
- `tests/project-velocity-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tests/project-viewer-ui-regressions.ps1`
- `tests/push-size-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/task-scope-regressions.ps1`
- `tests/task-worktree-regressions.ps1`

## Приёмка

- В `Get-PinnedExecutable` (`scripts/quality-gate.ps1`) добавлен allowlist HTTPS-префиксов (`PINNED_TOOL_URL_DISALLOWED` + runtime- и mutation-тесты в `tests/quality-gate-regressions.ps1`); `scripts/scan-git-objects.ps1` применяет owner/SYSTEM-only NTFS ACL на временный каталог скана; `config/capability-map.json` фиксирует статический SHA-256 каталога MCP (`df-mcp.ps1` проверяет его автоматически); `config/agent-capabilities.json` заменил placeholder-дайджесты на реальные `sha256:<64 hex>`, а `StudioWorkflow.psm1` отклоняет не-hex дайджесты как `NOT_ROUTABLE_CONFORMANCE`.
- Все 82 файла `.ps1`/`.psm1` унифицированы: `0` BOM, `0` пропущенных `#Requires -Version 7.6`, `0` пропущенных `Set-StrictMode` / `$ErrorActionPreference = 'Stop'`, `0` вызовов `Resolve-Path` без `-LiteralPath`; `.editorconfig`, `.gitattributes` и `.gitignore` дополнены (`*.sqlite*`, `.psm1`/`.psd1`/`.json`/`.md`/`.html`/`.mjs`/`.css`).
- `scripts/quality-gate.ps1` усилен (`Get-Command git` в начале, `.psd1`/`.githooks/*` (`sh -n`)/`project-viewer.html` (`node --check`), guard незарегистрированных сьютов, `--end-of-options` в `merge-base`, `Test-DfGateChecksAggregate`, `-TempRoot` для 4 сьютов viewer); усилены `ide-cache.ps1`, `verify-push-size.ps1`, `verify-runtime.ps1`.
- Полный `scripts/quality-gate.ps1` (`QUALITY-GATE=PASS`) и hosted CI на PR пройдены.
