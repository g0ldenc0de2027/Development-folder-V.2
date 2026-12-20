# T-454 — Audit A3 Remediation Wave D: Desktop, Readiness & Knowledge Base (`D01`–`D04`, `K01`–`K04`)

Статус: in_progress

## Зона файлов

- `tasks/T-454-audit-wave-d-desktop-readiness-kb-d01-k04.md`
- `control-center/README.md`
- `control-center/package.json`
- `control-center/scripts/build-ui.mjs`
- `control-center/src/core/shared-kb-inbox.mjs`
- `control-center/src/core/shared-kb-vault.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/ui/transport.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/test/control-center.test.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `scripts/build-desktop-installer.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/lib/KbIndex.psm1`
- `scripts/studio-readiness.ps1`
- `tests/desktop-installer-checks.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-readiness-checks.ps1`

## Приёмка

- **Bundle headroom:** `control-center/scripts/build-ui.mjs` включает `legalComments: 'none'`, `treeShaking: true` и безопасную минификацию межтегных пробелов `template.html`; `dist/app.html` укладывается в бюджет `AT-DS-11` (`1272 KB`).
- **D01 (P1):** Два явных адаптера транспорта (`createIdeExtAppsTransport` и `createDesktopHttpTransport`) в `transport.mjs` + защищённая передача сессии `/auth/launch?code=...` (`303`, одноразовый код, `HttpOnly; SameSite=Strict`, `no-referrer`), проверка `X-DF-CSRF` и `POST /api/ui/tool` в `desktop/src/main.mjs` без ослабления авторизации (`401`/`429`/`403`). Проверено в headless Chrome (`390×900` и `1440×900`): `0` исключений, `36` кнопок, выбор проектов, поиск по БЗ с `EXIT 0`.
- **D02 (P1):** `scripts/build-desktop-installer.ps1` подготавливает всю версию в `.versions/<slotId>/`, сверяет SHA-256 до переключения, ведёт `.df-install-journal.json`, откатывает обновление при блокировке `ui/app.html` (пропуская нетронутый заблокированный файл), восстанавливает состояние по журналу при повторе, сохраняет байт-в-байт `desktop-config.json` при идентичной переустановке и не использует рекурсивное удаление.
- **D03 (P1):** `scripts/studio-readiness.ps1` требует явный `-Profile` (`auto`/`full-with-ui`/`shell-only`/`minimal`), перечень `requiredPillars`, валидный `config/runtime-support.json`, `-AllowSchema2` для БЗ, известную версию продукта, валидный `app.html` + `tokens.manifest.json` (`outputs.df-tokens.css`) и прогон реального Desktop HTTP транспорта. Пустая директория с нулевым `app.html` или повреждённой разметкой завершается `blocked` (`exit 1`).
- **D04 (P2):** `control-center/package.json` содержит `setup:dev` и `verify`; `control-center/README.md` согласован с CI (`npm ci` → `ds:generate` → `ds:check` → `build` → `test`).
- **K01 (P2):** Единая функция `Get-KbCatalogSchemaInfo` в `KbIndex.psm1`; `df kb doctor` передаёт `-AllowSchema2`, возвращает `null` в `sharedRecords` для неподдерживаемой/повреждённой схемы и различает `empty`, `schema_1`, `schema_2`, `unsupported_schema`, `corrupt`.
- **K02 (P1):** `desktop/src/main.mjs` и `control-center/src/core/shared-kb-vault.mjs` строго проверяют `manifest.schemaVersion === 1`, `vaultRole`, `catalog.schemaVersion` (`1|2`), совпадение `catalog.projectId === manifest.projectId`, `expectedProjectId` даже при явном `sharedKbRoot`, а также явный allowlist статусов (`accepted`|`reviewed`) и блокировку `restricted`/`secret`/`private`.
- **K03 (P1):** `control-center/src/core/shared-kb-inbox.mjs` атомарно захватывает файл через `rename` в `_claiming/`, фиксирует решение эксклюзивным `wx` файлом `_triaged/_decisions/<id>.json`, пишет 1 запись в `triage-journal.jsonl`, обеспечивает идемпотентность, `409 INBOX_TRIAGE_CONFLICT` и восстановление зависших claim. 100 параллельных гонок 2 процессов OS дали строго 1 исход и 0 дублей.
- **K04 (P2):** Единое сканирование `scanSharedKbInboxSync` и курсорная пагинация `listSharedKbInboxPage` (`totalMatching`, `displayedCount`, `nextCursor`, `completedSkippedCount`, `invalidSkippedCount`) используются и в сводке vault, и в списке inbox.
