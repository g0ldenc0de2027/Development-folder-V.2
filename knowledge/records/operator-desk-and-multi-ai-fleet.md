# DF Studio Desk и Multi-AI Fleet (Lead Mode)

- Статус: принятая справка (Studio OS V3.27).
- Область: `scripts/lib/OperatorDesk*.ps1`, `scripts/lib/StudioWorkflow.psm1`, контракты `contracts/dialog.v1.schema.json` и `contracts/ai-roster.v1.schema.json`.

## Архитектура DF Studio Desk (`DESK-001..013`)
- **Безопасный корень данных (`Assert-DfDeskSafeDataRoot`):** запрещаются UNC, облачные папки (OneDrive, Dropbox, Google Drive, YandexDisk), каталоги внутри Git-репозитория и reparse-точки/junctions.
- **Честные гейты и полномочия:** текст ИИ-агента не может повысить `trust_level` или подделать permit; `G4_SPEC`, `G7_MERGE`, `G9` и `G10` разделены; `KILL_SWITCH` немедленно отзывает выданные permits и блокирует `export` (`DESK_EXPORT_BLOCKED_KILL_SWITCH`).
- **Слепой Раунд 1 и quorum-синтез:** отключённые агенты исключаются, независимость `vendor_family` проверяется, дрейф SHA помечает ревью `SUPERSEDED`, а дубликаты `collect` идемпотентны (при изменении текста — `409 Conflict`).
- **Контроль утечек и TTL:** режим `strict-local-only` блокирует внешний/ручной egress (`DESK_STRICT_LOCAL_BLOCKS_CLOUD`), ACL ролей фильтрует конфиденциальные записи БЗ до сборки пакетов, а TTL-очистка (по умолчанию 90 дней) уважает явный более длинный TTL и откатывает каталог при ошибке SQLite.
- **Защита путей и хэшей (`T-487`):** `DispatchId` проверяется на traversal, пустой `ExpectedSha256` отклоняется (`PINNED_HASH_INVALID`), `df-mcp.ps1` проверяет `capability-map.json` fail-closed.

## Протокол Multi-AI Fleet (Lead Mode)
- **Роль руководителя (Lead):** декомпозирует нетривиальные задачи в изолированные task packets (цель, разрешённые файлы, запрещённая зона, критерий готовности, самопроверка) с непересекающимися зонами записи или отдельными `git worktree`.
- **Перекрёстное ревью (Cross-Vendor Review):** критичные изменения безопасности и конфликтные ханки проверяются независимым семейством моделей в режиме read-only (например, DeepSeek Harness в `T-511`).
- **Гигиена приёмки:** Lead лично проверяет `git diff`, сборку, типы, тесты и `git status --short` на временные каталоги CLI-воркеров (`.mimocode/` и пр.). Ни один непроверенный результат воркера не отправляется в `main`.
