# T-206: Актуализация карточек V3, БЗ Schema 1 и документации

Задача: T-206
Статус: done
Ветка: task/T-206-hygiene-cards-kb-docs
Владелец: owner
Исполнитель: Antigravity

## Цель
Синхронизировать статусы всех 21 влитых карточек V3 (`T-172`..`T-178`, `T-185`..`T-198`), актуализировать устаревшие тела записей БЗ (`knowledge/records/project-map.md`, `knowledge/records/local-first.md`) с сохранением `schemaVersion = 1` в `knowledge/catalog.json`, а также устранить устаревшие противоречия в проектной документации.

## Зона файлов
- `tasks/T-206-hygiene-cards-kb-docs.md`
- `tasks/T-172-v3-df-cli-hub.md`
- `tasks/T-173-v3-kb2-sqlite-engine.md`
- `tasks/T-174-v3-mcp-and-project-factory.md`
- `tasks/T-175-v3-handover-and-backup.md`
- `tasks/T-176-v3-ui-themes-i18n-and-deps-audit.md`
- `tasks/T-177-v3-docs-rule16-and-task-gc.md`
- `tasks/T-178-v3-push-size-and-client-profiles.md`
- `tasks/T-185-premium-release-readiness-v36.md`
- `tasks/T-186-gate-perf-and-worktree-autocrlf.md`
- `tasks/T-187-native-pinvoke-startup-perf.md`
- `tasks/T-188-viewer-10-locales-rtl.md`
- `tasks/T-189-mcp-doctor-and-backup-tools.md`
- `tasks/T-190-fast-quick-gate-and-release-v37.md`
- `tasks/T-191-factory-starter-tests-and-dockerignore.md`
- `tasks/T-192-handover-secret-and-vs-hardening.md`
- `tasks/T-193-mcp-factory-and-profiles-tools.md`
- `tasks/T-194-release-1-0-0-v38.md`
- `tasks/T-195-deps-and-backup-hardening.md`
- `tasks/T-196-quality-gate-lpt-order.md`
- `tasks/T-197-mcp-gc-and-agents-preview.md`
- `tasks/T-198-release-1-0-0-v39.md`
- `knowledge/records/project-map.md`
- `knowledge/records/local-first.md`
- `knowledge/catalog.json`
- `tasks/README.md`
- `docs/roadmap.md`
- `AGENTS.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/local-knowledge.md`
- `docs/project-viewer.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`

## Приёмка
- Все 21 ранее влитые карточки V3 переведены в `Статус: done`.
- `knowledge/records/project-map.md` и `knowledge/records/local-first.md` отражают Studio OS V3 и Dual-KB 2.0 без хостовых путей/email; `knowledge/catalog.json` сохранён в Schema 1 с пересчитанными SHA-256 и `scripts/kb.ps1 check` проходит.
- Документация (`tasks/README.md`, `docs/roadmap.md` с сохранением исторической строки T-003 и инвариантов `quality-gate-regressions.ps1`, `AGENTS.md`, `spec/СОСТОЯНИЕ.md`, `docs/local-knowledge.md`, `docs/project-viewer.md`, `docs/studio-v3-guide.{ru,en}.md`) актуализирована, проходит `df-docs-and-gc-regressions.ps1`, `quality-gate-regressions.ps1`, `kb-regressions.ps1`, `kb2-regressions.ps1` и `df doctor -Release`.
