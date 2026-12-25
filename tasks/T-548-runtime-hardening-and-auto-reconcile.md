# T-548 — Runtime Hardening, Honest Diagnostics, Auto-Reconcile & Hook Noise Guard

Статус: done

## Цель
Устранить реальные дефекты, выявленные глубоким живым аудитом:
1. Убрать ложное срабатывание `HANDOVER_SECRET_DETECTED` на тестовой фикстуре в `control-center/test/cross-ide-handoff.test.mjs` (разделение литералов + обезличенный путь) без ослабления сканера секретов `ProjectHandover.psm1`.
2. Расширить пропуск безопасных относительных кодов ошибок (без `..` и букв диска) в `scripts/lib/DfMcpToolCall.ps1`, чтобы `handover_preview` и другие инструменты возвращали честный код вместо `MCP_INTERNAL_ERROR`.
3. Добавить фильтр временных отмен (`context canceled`, `Tool execution was canceled`, `operation aborted`, `SIGTERM`) в `PostToolUse`-хук `control-center/scripts/improvement-journal-cli.mjs`.
4. Добавить авто-закрытие устаревших открытых записей `shelfware_audit` (`Спящий модуль (baseline)` / `Неподключённый элемент`) в `seedShelfwareIntoJournal` (`control-center/src/modules/improvement-journal.mjs`), когда элемент больше не присутствует в отчёте `verify-no-shelfware.mjs` (кроме `L3`).
5. Автоопределение папки `Backups/` в `scripts/studio-readiness.ps1` (из `devFolderRoot` в `workspace-roots.json` или соседней папки родителя `.worktrees`).
6. Честный компактный тост `approve-pr-gated` в `control-center/src/ui/views/dual-mode-click-actions.mjs` (указывает на `gh pr review` без ложного «Approve подтверждён»).
7. Регрессионные тесты в `improvement-journal-automation.test.mjs`, `no-shelfware-audit.test.mjs` и живой `handover_preview` в `df-studio-mcp-cockpit.test.mjs`.

## Зона файлов

- `tasks/T-548-runtime-hardening-and-auto-reconcile.md`
- `tasks/INDEX.md`
- `control-center/test/cross-ide-handoff.test.mjs`
- `scripts/lib/DfMcpToolCall.ps1`
- `control-center/scripts/improvement-journal-cli.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `scripts/studio-readiness.ps1`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/test/improvement-journal-automation.test.mjs`
- `control-center/test/no-shelfware-audit.test.mjs`
- `control-center/test/df-studio-mcp-cockpit.test.mjs`
- `tests/df-template-feedback-regressions.ps1`

## Приёмка

- Живой `Export-DfHandoverPack -DryRun` и MCP `handover_preview` на корне `main` проходят без `HANDOVER_SECRET_DETECTED` / `MCP_INTERNAL_ERROR`.
- `hook-post-tool` игнорирует `context canceled` / `Tool execution was canceled`.
- `seed_shelfware_findings` авто-закрывает устаревшие открытые L2 `shelfware_audit` находки (`autoClosedCount`).
- `studio-readiness.ps1 -Json` видит реальные архивы `Backups/` (`backups.checked: true`).
- Все тесты `control-center`, `df-readiness-checks.ps1`, `df-mcp-regressions.ps1`, `ds:audit = 10.0/10 [PREMIUM]`, `AT-DS-11` и `NO-SHELFWARE=PASS` зелёные.
