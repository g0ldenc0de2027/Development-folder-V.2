# Desktop Shell, установщик и оркестратор ARBITER

- Статус: принятая справка (Studio OS V3.27).
- Область: `desktop/`, `scripts/build-desktop-installer.ps1`, `scripts/studio-readiness.ps1`, `orchestrator/`.

## Desktop Shell (`desktop/src/main.mjs`)
- **Аутентификация и транспорт:** одноразовый `/auth/launch` handoff с TTL `120s`, `HttpOnly` session cookie + CSRF-защита для `/api/ui/tool`, минимальная длина `launchToken >= 32` символов, LAN lockout (`429`) и отсутствие постоянного токена в standalone `stdout` (`T-454`, `T-493`).
- **Изоляция переносной общей БЗ (`T-507` + `T-493`):**
  - Строгая проверка совпадения `collectionId`/`projectId` (отклонение конфликтующих ID) и `schemaVersion` (`1` или `2`).
  - Позитивный allowlist `ALLOWED_KB_CLASSIFICATIONS = new Set(['portfolio-general'])` для объявленных классификаций (скрывает `internal`, `confidential`, `restricted`, `secret`, `private` и неизвестные значения).
  - Для записей со `scope === 'local'` или `scope === 'project'` обязательна точная проверка `originProjectId === vaultProjectId`.
- **Безопасный выбор UI-бандла:** пустые и небезопасные кандидаты пропускаются с переходом к следующему валидному бандлу.

## Установщик и готовность (`build-desktop-installer.ps1`, `studio-readiness.ps1`)
- Воспроизводимая сборка ZIP с SHA-256 манифестом, разделение `full-with-ui` и `shell-only`, запрет `OutDir` внутри Git-репозитория, запрет `DataRoot` внутри `InstallDir`, атомарный rollback при заблокированном `ui/app.html` и восстановление после прерванного switching-журнала.
- `studio-readiness.ps1` проверяет SHA-256 всех входов/выходов `tokens.manifest.json` и свежесть `control-center/dist/app.html` относительно исходников: устаревший бандл блокирует готовность с `uiReason: "stale_ui_bundle"` (`T-493`).

## Оркестратор ARBITER (`orchestrator/`)
- SQLite WAL журнал с хэш-цепочкой событий (`events`), 2-phase permits, идемпотентностью `operationKey`, учётом `usageUnknown` без обнуления резерва, fencing по `Lease-Epoch`, `INDETERMINATE` до read-back `no_effect_proven` и честной оценкой `E01`/`E02` (синтетические прогоны и дубликаты `taskRef` исключаются из `realSampleSize`, `autonomyEligible` остаётся `false`).
- Подтверждено `desktop` `16/16` и `orchestrator` `109/109` зелёных тестов.
