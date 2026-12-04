# T-213 — Вложение CycloneDX 1.5 SBOM в `df handover` и новые инструменты MCP (`deps_sbom`, `kb_promote_preview`)

Статус: done

## Зона файлов

- `scripts/lib/ProjectHandover.psm1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-handover-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tasks/T-213-handover-sbom-and-mcp-v2.md`

## Приёмка

- `Export-DfHandoverPack` (`df handover`) автоматически генерирует `sbom.cdx.json` (CycloneDX 1.5) в каталог и ZIP-архив сдачи, фиксирует `sbomFile`, `sbomSha256` и `sbomComponentCount` в `HANDOVER-MANIFEST.json` и поддерживает `-SkipSbom` для явного отключения.
- `DfMcp.psm1` публикует и обслуживает 18 инструментов Control Plane, добавив zero-write `deps_sbom` и `kb_promote_preview`.
- `df-handover-regressions.ps1`, `df-mcp-regressions.ps1`, `df-cli-regressions.ps1`, `df gate -Quick` и `df doctor -Release` проходят без ошибок.
