# T-214 — Профили `py-data`/`db-stack` (`9` стеков), сверка `baseSync` (`df task sync`) и федеративный `df kb doctor`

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
- `tasks/T-214-data-db-profiles-and-base-sync.md`

## Приёмка

- Каталог `config/project-profiles.json` и `ProjectFactory.psm1` расширены с 7 до 9 профилей (`py-data`, `db-stack`), включая композитный `pyproject.toml`, `src/pipeline.py`, `compose.data.yaml` (pinned `postgres:17.2-alpine`, `redis:7.4-alpine`) и `migrations/001_init.sql`.
- `Invoke-DfDepsAudit` и `New-DfSbom` проверяют `db-stack` (`DEPS_DB_FLOATING_IMAGE`), определяют `py-data` и генерируют `pkg:oci/` компоненты из `compose.data.yaml`.
- В `scripts/df.ps1` добавлены `df task sync` / `checks.baseSync` (в `df doctor -Deep`/`-Release`) и обогащение `df kb doctor` данными федерации `KbIndex.psm1` без нарушения обратной совместимости `scripts/kb.ps1`.
- Все таргетные регрессии (`df-factory`, `df-deps`, `df-cli`, `df-mcp`) и `df gate -Quick` проходят без ошибок.
