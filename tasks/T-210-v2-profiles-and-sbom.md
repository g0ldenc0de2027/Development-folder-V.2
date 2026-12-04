# T-210 — 2 новых профильных стека (`rust-service`, `dotnet-api`) и офлайн CycloneDX 1.5 SBOM (`df deps sbom`)

Статус: done

## Зона файлов

- `config/project-profiles.json`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/df.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tasks/T-210-v2-profiles-and-sbom.md`

## Приёмка

- Каталог профилей `config/project-profiles.json` расширен с 5 до 7 стеков (`rust-service` и `dotnet-api`) с привязанными версиями в `mise.toml` и шаблонами репозитория в `ProjectFactory.psm1`.
- `Invoke-DfDepsAudit` проверяет lockfiles, pinned версии и режимы блокировки по всем 7 стекам, включая `Cargo.lock` / `Cargo.toml` и `packages.lock.json` / `<RestorePackagesWithLockFile>` / `*.csproj` / `Directory.Packages.props`.
- `New-DfSbom` (`df deps sbom`) генерирует детерминированный офлайн CycloneDX 1.5 JSON SBOM с `purl` по всем 7 стекам, SHA-256 аттестацией и атомарной записью в `-OutPath`.
