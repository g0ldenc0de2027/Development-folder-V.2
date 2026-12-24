# T-537 — Full Repo "No-Shelfware" Audit, Live Wiring, Journal Seeding & CI Gate

Статус: done

## Цель

Исключить «модули на полке» (код написан и проходит юнит-тесты, но не подключён в живой рантайм/UI/CLI):
1. Построить детерминированный 5-проводный сканер `scripts/verify-no-shelfware.mjs` (import-graph reachability, UI `data-action` parity, `capabilities.json` → registered view parity, installer shipping, ratchet baseline `config/shelfware-baseline.json`).
2. Доподключить оба неподключённых модуля в `control-center/src/core/` (`evidence-read-model.mjs` → `spec-gate-security.mjs`, `cross-ide-worktree-reader.mjs` → `backup-handover.mjs`) и убрать лишний `data-action="operator-draft-input"` на `<textarea>` (сделать **0** мёртвых/неподключённых элементов в `control-center/`).
3. Подключить мост `control-center/src/core/shelfware-audit-bridge.mjs` в **«Журнал улучшений»** (`audit_shelfware` + `seed_shelfware_findings` в `app_improvement_journal_action`), чтобы все спорные/спящие модули (`orchestrator/src/*` и ops-скрипты) сразу попадали живыми карточками `IMP-NNNN` для разбора и трибунала ИИ.
4. Запереть регрессии двумя автоматическими барьерами: **Guard 6** в `architecture-guards.test.mjs` и шаг `no-shelfware` в `scripts/quality-gate.ps1`.

## Зона файлов

- `config/shelfware-baseline.json`
- `tasks/INDEX.md`
- `tasks/T-537-no-shelfware-audit-wiring-gate.md`
- `scripts/quality-gate.ps1`
- `scripts/verify-no-shelfware.mjs`
- `control-center/package.json`
- `control-center/src/core/shelfware-audit-bridge.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/ui/views/improvement-journal-view.mjs`
- `control-center/src/ui/views/operator-desk-view.mjs`
- `control-center/test/architecture-guards.test.mjs`
- `control-center/test/no-shelfware-audit.test.mjs`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `node scripts/verify-no-shelfware.mjs --baseline config/shelfware-baseline.json --mode block` → `NO-SHELFWARE=PASS`, `0` unwired в `control-center/src`, `0` `deadUiActions`.
- `config/shelfware-baseline.json` не содержит ни одного файла из `control-center/src/`.
- `app_improvement_journal_action` поддерживает `audit_shelfware` (`public-read`) и `seed_shelfware_findings` (`authenticated-write`), с UI-кнопками в `improvement-journal-view.mjs` (`ds:audit = 10.0/10 [PREMIUM]`).
- `scripts/quality-gate.ps1` и Guard 6 в `architecture-guards.test.mjs` блокируют появление новых неподключённых модулей и мёртвых `data-action`.
- `test/no-shelfware-audit.test.mjs` и все проверки репозитория проходят без регрессий.
