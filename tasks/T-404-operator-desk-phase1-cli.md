# T-404 — Phase 1 DF Studio Desk CLI, AI Roster, Dual-KB recall, Exchange bridge, and 90d TTL

Статус: in_progress

## Зона файлов

- `tasks/T-404-operator-desk-phase1-cli.md`
- `tasks/T-403-operator-desk-spec.md`
- `tasks/T-402-harden-cc-core-security-perf-installer.md`
- `tasks/INDEX.md`
- `scripts/lib/OperatorDesk.psm1`
- `scripts/df.ps1`
- `scripts/quality-gate.ps1`
- `tests/quality-gate-regressions.ps1`
- `contracts/dialog.v1.schema.json`
- `contracts/ai-roster.v1.schema.json`
- `tests/df-desk-checks.ps1`
- `tests/df-design-regressions.ps1`
- `config/capability-map.json`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- Реализован модуль `scripts/lib/OperatorDesk.psm1` (`Layer A READY`, строго по [spec/operator-desk.md](../spec/operator-desk.md), `DESK-001`..`DESK-013`): файловые треды `df.dialog.v0` в локальном `dataRoot` (`LF`, `body_sha256`, `<= 32 КиБ` + `attachments/`), валидация и управление реестром `ai-roster.json` (`ВКЛ/ВЫКЛ`, ручной выбор `👑 Главного ИИ`, `vendor_family`, `allowed_data_classes`), карточки `dialog.v1`, идемпотентность `clientMessageId`/`operationKey` (`duplicate: true` / `409 Conflict`), раздельные гейты `G4`/`G7`/`G9`/`G10`, пре-диспатч вызов `Dual-KB 2.0` (`df kb recall -IncludeShared` с явным `KB_SHARED_UNAVAILABLE` и NDA-фильтрацией), мост раздачи в 8 каталогов `Паки для заданий ИИ` + `_RELEASE_V318_HUB` + `project-viewer-v2-owner-decisions.json`, 90-дневный TTL с ручной и автоматической очисткой (`CEM-004`), экспорт в Git только итогов и решений (`6А`).
- Подключены CLI-команды `df desk` (`init|roster|new|list|read|ask|dispatch|collect|synthesize|approve|export|purge|status`), `df ask` и `df approve` в `scripts/df.ps1` (`22` команды CLI вместе с `df design`), при сохранении `34` инструментов `df-mcp` до Фазы 3.
- Закрыты аудит-находки `D01–D06`, `NEW-12`, `NEW-13` и `G06`: строгий отказ `dispatch` после `KILL_SWITCH`/отзыва, запрет `PermitId` при `Decision != APPROVED`, жёсткая привязка треда к `projectRoot`/`projectId` (включая `-DryRun` и `export`), единое побайтовое хэширование + проверка `ExpectedSha256` во всех режимах `collect`, pre-flight проверка `ExchangeRoot` и `delivery_receipt.sha256`, экспорт только утверждённого по живому SHA-256 синтеза и allowlist-гейтов, приоритет `expires_at_utc` + откат при ошибке SQLite в `purge`, а также ужесточённые JSON Schema и проверка ссылок ростера.
- Закрыты ранее влитые карточки `T-402` и `T-403` (`Статус: merged`), пересобран `tasks/INDEX.md`, обновлены `config/capability-map.json`, `docs/studio-v3-guide.{ru,en}.md` и `spec/СОСТОЯНИЕ.md`.
- Добавлен набор регрессионных тестов `tests/df-desk-checks.ps1` (`AT-01`, `AT-03`, `AT-04`, `AT-05`, `AT-06`, `AT-11`, `AT-13`, `AT-17`, `AT-19`, `AT-20`, `AT-23`, `AT-24`), подключённый в `tests/df-cli-regressions.ps1`; проходят `df-desk-checks.ps1`, `df-cli-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `df-mcp-regressions.ps1`, `quality-gate-regressions.ps1`, `df gate -Quick`, `df doctor -Release`, `df task audit` (`staleCount: 0`).
