# T-410 — Audit Wave 5: KB, MCP, Project Viewer, StudioBackup, SpecEngine & Docs P1/P2 (K04–K13, NEW-07, NEW-08, B04, B05, G03)

Статус: in_progress

## Зона файлов

- `tasks/T-410-audit-wave5-kb-viewer-backup-spec.md`
- `tasks/INDEX.md`
- `scripts/lib/KbIndex.psm1`
- `scripts/kb.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/df.ps1`
- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `scripts/lib/StudioBackup.psm1`
- `scripts/lib/SpecEngine.psm1`
- `config/capability-map.json`
- `docs/local-knowledge.md`
- `tests/kb2-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tests/df-backup-regressions.ps1`
- `tests/df-spec-checks.ps1`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- `K04`: `Ensure-FreshKbIndex` верифицирует SHA-256 `catalog.json` и записей `.md` при попадании в процессный кэш свежести; модификация тела равной длины с восстановленным `mtime` немедленно обнаруживается как `KB2_HASH_MISMATCH`.
- `K05`: `Search-KbIndex` сохраняет видимость будущих преемников в настоящем без `-AsOf`, `Read-KbCatalogNormalized` отклоняет дублирующихся преемников (`KB2_DUPLICATE_SUPERSEDE`), а `Invoke-KbAcceptDraft` запрещает повторное вытеснение уже вытеснённой записи (`KB2_ALREADY_SUPERSEDED`).
- `K06`: `scripts/kb.ps1` допускает исторический `review` для записей Schema 2 в статусе `superseded` с полной валидацией полей `review`, обеспечивая прохождение цепочки `accept -Supersedes -> kb check -AllowSchema2 -> Test-DfBackupRestoreDrill`.
- `K07`: `DfMcp.psm1` использует `ConvertFrom-McpJsonRaw` через `System.Text.Json.JsonDocument`, сохраняя миллисекунды и часовой пояс строк ISO без усечения до целых секунд.
- `K09 / K10`: `Search-KbIndex` и `Search-KbFederated` проверяют общий размер ответа `<= $MaxOutputBytes` даже при пустых/крупных метаданных; `DfMcp.psm1` валидирует `limit` (1..50) и `maxOutputBytes` (512..131072) до запуска поиска (`MCP_INVALID_ARG:*`).
- `K11 / K12`: `scripts/project-viewer.html` отменяет устаревшие поиски (`AbortController` + `studioKbSeq`) и атомарно заменяет список результатов; `Search-StudioKb` явно сообщает `requestedShared`, `scope`, `partial`, а UI показывает статус недоступной общей БЗ даже при 0 результатах.
- `K13`: `docs/local-knowledge.md` документирует `-MaxDepth 1..4`, а `scripts/df.ps1 kb graph` поддерживает совместимый псевдоним `-Hops`.
- `NEW-07`: `recheckAfter` канонизируется, участвует в расчёте `isStale`/`freshnessStatus` (`stale` / `unverified` / `fresh`) на выдаче, и учитывается в `Invoke-KbFreshnessRadar` наряду со `stale_after`.
- `NEW-08`: `Get-KbGraphWalk` и `kb_graph` ограничивают число путей параметром `-MaxPaths` (и SQLite CTE `LIMIT`), возвращая `truncated`.
- `B04`: `scripts/project-viewer.ps1` и `project-viewer.html` проверяют реальную валидность SHA-256 sidecar, ZIP `BACKUP-MANIFEST.json` и подписи `.sig.json`, не показывая зелёный статус для пустых sidecar или битых ZIP.
- `B05`: `StudioBackup.psm1` симметрично ограничивает 20 000 файлов / 512 МиБ, потоково хеширует при создании, выполняет самопроверку до публикации, и проверяет SHA-256 всех файлов `studio/` в `Test-DfBackupRestoreDrill`.
- `G03`: `SpecEngine.psm1` фиксирует грязное дерево/незакоммиченный тест (`TEST_MODIFIED_UNCOMMITTED`, `WORKING_TREE_DIRTY`), требует `commit_sha` в `-RequireEvidenceReports` и проверяет `test_sha256` при наличии.
- Все 6 целевых наборов (`kb2-regressions.ps1`, `df-mcp-regressions.ps1`, `project-viewer-regressions.ps1`, `df-backup-regressions.ps1`, `df-spec-checks.ps1`, `df-docs-and-gc-regressions.ps1`, `kb-regressions.ps1`) и `quality-gate.ps1` проходят PASS.
