# T-201 — Hardening ProjectFactory scaffolds and DepsAudit supply-chain parser

Статус: done

## Зона файлов

- `tasks/T-201-factory-deps-audit.md`
- `config/project-profiles.json`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/DepsAudit.psm1`
- `scripts/df.ps1`
- `tests/df-factory-regressions.ps1`
- `tests/df-deps-regressions.ps1`

## Приёмка

- В `config/project-profiles.json` зафиксирован `uv = "0.6.14"` (убран `"latest"`).
- В `ProjectFactory.psm1`: `Invoke-FactoryGit` переведён на async `ReadToEndAsync()`, `--no-pager`, `--no-optional-locks`, `GIT_CONFIG_NOSYSTEM=1` и `Dispose()`; `.devcontainer/devcontainer.json` использует `ubuntu-24.04`; `.github/workflows/ci.yml` добавляет `jdx/mise-action@v2` и `subosito/flutter-action@v2`; шаблоны `ts-web`/`py-api`/`flutter-app` дополнены `devDependencies` + `tsconfig.json`, `[dependency-groups]` + `pythonpath`, `dev_dependencies`.
- В `DepsAudit.psm1`: last-wins разбор `.npmrc`, секционный разбор `pyproject.toml` без ложного срабатывания на glob в `[tool.setuptools.packages.find]`, поддержка многострочного `require (...)` в `go.mod`, пустых ограничений `pkg:` в `pubspec.yaml`, сброс `USER` на каждом `FROM`, проверка тега по последнему сегменту образа и `root:group` / `0:gid` в `Dockerfile`.
- В `scripts/df.ps1`: `df new` пробрасывает `-GitAuthorName`/`-GitAuthorEmail`; `df deps audit` завершается с non-zero кодом при `status = fail`.
- Пройдены `df-factory-regressions.ps1`, `df-deps-regressions.ps1`, `df-cli-regressions.ps1`, `df-mcp-regressions.ps1`, `df gate -Quick`, `df task scope`, `df doctor -Release` и hosted CI.
