# T-262 — backup inbox kb schema2

Статус: in_progress

## Зона файлов

- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/KbIndex.psm1`
- `scripts/kb.ps1`
- `scripts/df.ps1`
- `scripts/task-worktree-audit.ps1`
- `knowledge/catalog.json`
- `tests/df-backup-regressions.ps1`
- `tests/kb-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tests/task-worktree-regressions.ps1`
- `tasks/T-262-backup-inbox-kb-schema2.md`

## Приёмка

- `StudioBackup.psm1`: опциональный слой `-IncludeInbox`, лимит compression-ratio (`<= 100`, `BACKUP_ZIP_BOMB_RATIO`) и CLI `df backup drill`.
- `df kb inbox list|show|validate|reject`: полный цикл локальной очереди черновиков, диагностика `.part`, guard непустого inbox перед удалением/публикацией task-worktree (`task-worktree-audit.ps1`, `df task gc`).
- `V2/knowledge/catalog.json` переведён на `schemaVersion = 2` (`collectionId`, `scope`, `classification`, `validFrom`, `entities`, `relations`, токен `author:` во всех 27 записях), `kb.ps1` поддерживает Schema 1 и Schema 2 + пагинацию `-Offset` в `search` + `-Ids` в `context`, а `KbIndex.psm1` кэширует проверку SHA-256 корпуса на неизменных файлах (`O(1)`).
- Все целевые регрессионные сьюты и `scripts/quality-gate.ps1` зелёные (`QUALITY-GATE=PASS`).
