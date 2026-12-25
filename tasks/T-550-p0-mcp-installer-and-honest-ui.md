# T-550 — P0 Hotfix: MCP Fleet Installer (MiMo Schema + `--data-dir`), Honest UI Error Handling & Packaging Hardening

- **Статус**: `done`
- **Ветка**: `task/T-550-p0-mcp-installer-and-honest-ui`
- **Цель**: Устранить все подтверждённые A3-аудитом P0 и критичные P1 дефекты: восстановить живой `mimo` CLI (`rootKey: 'mcp'` + `opencode-local`), добавить `--data-dir` и канонические флаги `df-studio` во все 5 IDE/CLI, исправить баги парсеров TOML/JSONC/DeepSeek, убрать фейковые зелёные тосты поверх `ok: false`, исправить упаковку `.npmrc` / `design-system/dist/` / `$env:PLUGIN_ROOT` и добавить Red→Green регрессионные тесты.

## Зона файлов

- `tasks/T-550-p0-mcp-installer-and-honest-ui.md`
- `tasks/INDEX.md`
- `control-center/src/core/mcp-installer-plan.mjs`
- `control-center/src/core/mcp-client-installer.mjs`
- `control-center/src/modules/fleet-models.mjs`
- `control-center/scripts/install-fleet-mcp.mjs`
- `scripts/install-control-center.ps1`
- `control-center/rules/AGENTS.md`
- `control-center/scripts/improvement-journal-cli.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/app-todo-actions.mjs`
- `control-center/src/ui/views/backup-folder-modal.mjs`
- `control-center/src/ui/views/improvement-journal-view.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/ui/views/operations-telemetry-panels.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/modules/workspace-picker.mjs`
- `control-center/src/ui/views/create-project-view.mjs`
- `control-center/src/modules/mission-control.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/ai-dialog.mjs`
- `control-center/src/ui/views/ai-dialog-view.mjs`
- `control-center/src/ui/views/mcp-installer-panel.mjs`
- `control-center/test/mcp-hygiene-installer.test.mjs`
- `control-center/test/spec-studio.test.mjs`
- `control-center/test/dual-mode-ui.test.mjs`
- `control-center/test/improvement-journal.test.mjs`
- `control-center/test/improvement-journal-automation.test.mjs`
- `control-center/test/audit-wave4-regressions.test.mjs`

## Критерии приёмки

- [x] `xiaomi-mimo` генерирует `mcp.<name> = { type: "local", command: [...] }`, чистит устаревший `mcpServers`, а живой `mimo mcp list` и `mimo run` возвращают `RC=0`.
- [x] `df-control-center` регистрируется во всех авто-устанавливаемых IDE/CLI с `--data-dir <dataDir>`, а `df-studio` — с `-NoLogo -NoProfile -NonInteractive -File ... -ProjectRoot ...`.
- [x] `stripJsoncComments` не портит строки `"x,}"` и поддерживает trailing comma перед `//` и `/* */`, `extractTomlSection` не дублирует таблицы с `# comment`, неизвестные `targetIds` возвращают `ok: false`, неустановленные клиенты не создают пустые каталоги.
- [x] `app-click-handler.mjs` (`<= 1500 LOC`), `dual-mode-click-actions.mjs`, `app-todo-actions.mjs`, `backup-folder-modal.mjs`, `improvement-journal-view.mjs`, `operations-telemetry-panels.mjs` честно показывают ошибки при `ok: false` / `isError: true` / недоступности.
- [x] `spec-studio` не перезаписывает `.df-spec-studio.json` при `downgradeBlocked`; `workspace-picker` собирает предупреждения вместо пустого `catch {}`; `mission-control` Doctor не пропускает тихо отсутствующие `kbRoot`/скрипты; `knowledge-base` `inbox_list` возвращает `ok: false` при отключённом vault; `ai-dialog` честно маркирует локальный черновик (`verified_by_df: false`, `kbVaultStatus === 'connected'`).
- [x] `install-control-center.ps1` копирует `.npmrc`, хеширует `design-system/dist/` и передаёт `--data-dir`; `rules/AGENTS.md` использует `$env:PLUGIN_ROOT`; хук фиксирует non-zero gate exit даже без stderr.
- [x] Все тесты `control-center`, `desktop`, `ds:check`, `ds:audit` (30/30 `10.0/10 PREMIUM`), `AT-DS-11`, `NO-SHELFWARE`, `verify-architecture-budget`, кросс-ревью WorkBuddy и Hosted CI зелёные.
