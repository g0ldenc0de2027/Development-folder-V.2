# T-260 — Atomic project factory, SHA-pinned generated CI, and pnpm/uv lockfile parsers

Статус: in_progress

## Зона файлов

- `tasks/T-260-factory-atomic-lockparsers.md`
- `config/project-profiles.json`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/DepsAudit.psm1`
- `tests/df-factory-regressions.ps1`
- `tests/df-deps-regressions.ps1`
- `tests/df-e2e-blackbox-regressions.ps1`

## Приёмка

- `New-DfProject` (`scripts/lib/ProjectFactory.psm1`) выполняется атомарно через staging-директорию и `[IO.Directory]::Move` с полной уборкой при сбое (повторный запуск с тем же именем проходит без `FACTORY_TARGET_NOT_EMPTY`).
- Генерируемый `.github/workflows/ci.yml` фиксирует `jdx/mise-action` (`c37c93293d6b742fc901e1406b8f764f6fb19dac`) и `subosito/flutter-action` (`1a449444c387b1966244ae4d4f8c696479add0b2`) на полные 40-hex commit SHA без плавающих `@v2`.
- В `config/project-profiles.json` разделены `bootstrapCiCommands` и строгие `releaseCiCommands` для всех 9 профилей; `New-DfProject` поддерживает `-CiMode bootstrap|release` и матрично проверен по всем 9 профилям.
- В `scripts/lib/DepsAudit.psm1` (`Get-DepsLockInventory`) добавлены парсеры `pnpm-lock.yaml` (v6/v9) и `uv.lock` (v1), дающие `resolution.complete = $true` и `resolved-lock` CycloneDX SBOM для `ts-web`, `py-api` и `py-data`.
- Регрессионные наборы `df-factory-regressions`, `df-deps-regressions`, `df-e2e-blackbox-regressions`, полный `scripts/quality-gate.ps1` (`QUALITY-GATE=PASS`) и hosted CI на PR пройдены.
