# T-439 — Portable shared KB vault binding, validation, and Shared KB Gate overlay

Статус: merged

## Зона файлов

- `tasks/T-439-portable-shared-kb-gate.md`
- `tasks/INDEX.md`
- `control-center/package.json`
- `control-center/src/core/config-store.mjs`
- `control-center/src/core/df-runner.mjs`
- `control-center/src/core/shared-kb-vault.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `scripts/lib/KbIndexFederation.ps1`

## Приёмка

- Добавлен модуль [shared-kb-vault.mjs](../control-center/src/core/shared-kb-vault.mjs): строгая проверка переносного vault (`.kb-vault.json`, `vaultRole = unified-kb-obsidian`, `projectId`, `knowledge/catalog.json`, `rules/policy-lock.json`, `REBIND_VAULT.cmd`, `RW/RO`, предупреждения для UNC / облачной синхронизации / symlink), сохранение с `NTFS`-повторами `EPERM`/`EBUSY`/`EACCES`, якорь носителя (`relativePath`, `pathOnVolume`, `volumeLabel`, `volumeSerial`, `expectedProjectId`), список недавних общих БЗ (`recentSharedKbs`), нативный Windows-диалог выбора папки и обнаружение кандидатов без тихой подмены.
- `config-store.mjs` и `scripts/lib/KbIndexFederation.ps1` (`Resolve-KbSharedRoot` + `DF_WORKSPACE_ROOTS_PATH` из `df-runner.mjs`) проверяют `.kb-vault.json` и `expectedProjectId` (сохраняя обратную совместимость для фикстур без `.kb-vault.json` и `FR-009` `CONFIGURED_KB_ROOT_MISSING`).
- `knowledge-base.mjs` добавляет действия `vault_inspect`, `vault_discover`, `vault_pick_folder`, `vault_connect`, `vault_disconnect` и жёстко блокирует `recall -IncludeShared` (`KB_SHARED_UNAVAILABLE`), когда общая БЗ не подключена или не прошла проверку.
- В UI (`shared-kb-gate.mjs`, `app-modals.mjs`, `engineering-views.mjs`, `app-click-handler.mjs`) добавлен оверлей **«Подключение переносной общей Базы знаний»** (`role="dialog"`, поле пути, «Обзор…», «Проверить», превью паспорта, кандидаты с ручной подстановкой, недавние БЗ и кнопка **«Продолжить без общей БЗ»**), а также карточка местоположения в разделе `knowledge-base`.
- Добавлены юнит-тесты `control-center/test/shared-kb-vault.test.mjs`; все файлы `< 1500` LOC.
