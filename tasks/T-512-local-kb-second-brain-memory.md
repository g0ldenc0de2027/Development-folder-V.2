# T-512 — local kb second brain memory

Статус: in_progress

## Зона файлов

- `README.md`
- `control-center/scripts/build-ui.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/engineering-views.mjs`
- `control-center/src/ui/views/local-kb-brain.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `docs/handoff.md`
- `docs/local-knowledge.md`
- `docs/studio-v3-guide.en.md`
- `docs/studio-v3-guide.ru.md`
- `knowledge/README.md`
- `knowledge/catalog.json`
- `knowledge/decisions/README.md`
- `knowledge/records/control-center-architecture-security.md`
- `knowledge/records/design-system-engine-v3.md`
- `knowledge/records/desktop-shell-and-arbiter-runtime.md`
- `knowledge/records/local-ci-studio-offline-architecture.md`
- `knowledge/records/operator-desk-and-multi-ai-fleet.md`
- `knowledge/records/project-map.md`
- `knowledge/records/second-brain-mental-model-v327.md`
- `knowledge/records/second-brain-moc.md`
- `knowledge/records/zero-audit-debt-and-immune-lessons.md`
- `knowledge/УРОКИ.md`
- `scripts/df.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbIndexFederation.ps1`
- `scripts/lib/KbIndexInbox.ps1`
- `spec/СОСТОЯНИЕ.md`
- `tasks/T-512-local-kb-second-brain-memory.md`
- `tests/kb2-regressions.ps1`

## Приёмка

- Локальный корпус БЗ расширен с `32` до `40` принятых канонических записей Schema 2 (`100%` покрытие графом, `0` сирот, `100%` дат пересмотра `recheckAfter`, `author:Antigravity:lead` в `sources`).
- Добавлены `Get-KbProjectRadar` (`df kb radar`) и `Get-KbContextualBrief` (`df kb brief`: BM25/federated + 2-hop граф + `recordTrust: untrusted` + ограничение `MaxBytes`); `Build-KbMentalModel` приоритизирует `mental-model -> decision -> lesson -> observation -> fact`.
- В Control Center добавлены read-only действия `local_read` (allowlist + `realpath` traversal guard + cap `64 KiB` + backlinks), `graph`, `radar`, `brief`, обогащённый `getSummary().data.localKb` и компактная панель `local-kb-brain.mjs` с экранированием XSS и пометкой `untrusted`.
- Расширена безопасная компакция HTML-шаблонов в `control-center/scripts/build-ui.mjs`, сохраняющая бюджет `AT-DS-11` (`dist/app.html` `1169 KB`, `<= 51200 B` gzip delta).
- Синхронизированы `DOCS-SSOT` счётчики (`32 -> 40`) и справка `df.ps1` (`df-help-parity.ps1`).
- Все локальные проверки (`kb.ps1 check -AllowSchema2`, `kb2-regressions.ps1`, `kb-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `df-architecture-checks.ps1`, `df-mcp-regressions.ps1`, `control-center` `ds:check`/`build`/`verify` `332/332`) — PASS.
- Проведено кросс-вендорное ревью DeepSeek Harness: закрыты все 9 замечаний (1 High: потоковая проверка SHA-256 при `local_read` с `LOCAL_KB_HASH_MISMATCH`, 6 Medium и 2 Low: ограничение 2 MiB и граница UTF-8, backlinks по `relations`, обогащение stub-сущностей, `readSeq`-защита от гонки, бейдж `UNVERIFIED`, безопасное усечение суррогатных пар и нормализация заголовка `brief` в бюджете `MaxBytes`); повторные целевые прогоны (`kb2-regressions.ps1`, `shared-kb-vault.test.mjs`, `design-system.test.mjs` `43/43`) — PASS.
