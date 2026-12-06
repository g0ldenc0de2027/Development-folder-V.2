# T-211 — Актуализация документации, roadmap, состояния спецификации и локальной БЗ под V3 + федерацию

Статус: done

## Зона файлов

- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `docs/local-knowledge.md`
- `docs/roadmap.md`
- `spec/СОСТОЯНИЕ.md`
- `knowledge/records/project-map.md`
- `knowledge/records/local-first.md`
- `knowledge/catalog.json`
- `tasks/T-211-spec-readiness-and-docs-v2.md`

## Приёмка

- Руководства [docs/studio-v3-guide.ru.md](../docs/studio-v3-guide.ru.md) и [docs/studio-v3-guide.en.md](../docs/studio-v3-guide.en.md) отражают все 15 команд, федеративный поиск `df kb recall -IncludeShared`, `df kb promote`, `df deps sbom` и все 7 стеков (`ts-web`, `py-api`, `go-service`, `flutter-app`, `docker-infra`, `rust-service`, `dotnet-api`).
- Обновлены `docs/local-knowledge.md`, `docs/roadmap.md` (с сохранением исторических защищённых строк `T-003` и секции 0 без открытых чекбоксов), `spec/СОСТОЯНИЕ.md`, `knowledge/records/project-map.md`, `knowledge/records/local-first.md` и `knowledge/catalog.json` (Schema 1, актуальные SHA-256 и `review.at <= UtcNow`).
- `scripts/kb.ps1 check`, `df-docs-and-gc-regressions.ps1`, `quality-gate-regressions.ps1`, `kb-regressions.ps1`, `kb2-regressions.ps1`, `df gate -Quick` и `df doctor -Release` проходят на чистом worktree `T-211`.
