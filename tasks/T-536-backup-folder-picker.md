# T-536 — Backup Folder Picker Window (Global + Per-Project Override + Autopilot & Drill Sync)

Статус: done

## Цель

Добавить нативное окно выбора папки для бэкапов в DF Control Center с глобальной настройкой (и подпапками по проектам), переопределением на конкретный проект, живыми проверками безопасности/свободного места на диске, синхронизацией с `studio-autopilot.ps1` и пробросом эффективной папки во все операции (`backup_run`, `backup_dryrun`, `verify_archive`, `backup_drill`, список архивов, `ViewerStudioStatus.psm1`, `studio-readiness.ps1`).

## Зона файлов

- `tasks/INDEX.md`
- `tasks/T-536-backup-folder-picker.md`
- `control-center/package.json`
- `control-center/src/core/backup-folder.mjs`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/df-runner.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/backup-handover.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/src/ui/views/backup-folder-modal.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/minimal-mode-view.mjs`
- `control-center/test/backup-folder-picker.test.mjs`
- `scripts/lib/ViewerStudioStatus.psm1`
- `scripts/studio-readiness.ps1`

## Приёмка

- `control-center/src/core/backup-folder.mjs` реализует валидацию (жёсткие блокеры: UNC, symlink/junction, внутри git/проекта, файл вместо папки; предупреждения: облачная папка, тот же диск, `<10 ГБ`/`<2 ГБ` свободно), резолв приоритета (`project_override` → `global/default` ± подпапка), запись `backupsDir` в `workspace-roots.json` и безопасную синхронизацию `studio-autopilot.ps1` с `.bak`.
- Все действия `app_backup_action` работают с эффективной папкой и классифицированы в `tool-auth-policy.mjs` (Default-Deny).
- Модальное окно `backup-folder-modal.mjs` доступно из *Бэкапы и Handover*, *Minimal mode* (*Проверка и приёмка*) и `Ctrl+K`, проходит `ds:audit` на `10.0/10 [PREMIUM] (blockers: 0)`.
- `ViewerStudioStatus.psm1` и `studio-readiness.ps1` уважают `$env:DF_BACKUPS_DIR` и `workspace-roots.json` `backupsDir`.
- Тесты `backup-folder-picker.test.mjs` и весь набор проверок репозитория проходят без регрессий.
