# T-195 — Harden DepsAudit C3 lockfile/dockerignore rules and StudioBackup exclusions

Статус: in_progress

## Зона файлов

- `tasks/T-195-deps-and-backup-hardening.md`
- `scripts/lib/DepsAudit.psm1`
- `scripts/lib/StudioBackup.psm1`
- `tests/df-deps-regressions.ps1`
- `tests/df-backup-regressions.ps1`

## Приёмка

- В `DepsAudit.psm1` при tier `C3` отсутствие lockfile (`DEPS_TS_LOCKFILE_MISSING`, `DEPS_PY_LOCKFILE_MISSING`, `DEPS_GO_SUM_MISSING`, `DEPS_FLUTTER_LOCKFILE_MISSING`) повышается до `error`, плавающие semver-диапазоны (`^`, `~`) в `package.json` фиксируются как `DEPS_TS_FLOATING_RANGE`, а отсутствие `.dockerignore` при наличии `Dockerfile` фиксируется как `DEPS_DOCKER_IGNORE_MISSING`.
- В `StudioBackup.psm1` в список пропускаемых каталогов добавлены `node_modules`, `.venv`, `__pycache__`, `.vs`, а в список расширений — `.p12`, `.pfx`, `.jks`, `.kdbx`.
- `tests/df-deps-regressions.ps1`, `tests/df-backup-regressions.ps1`, `tests/df-mcp-regressions.ps1`, `df doctor -Release` и `quality-gate` пройдены без ошибок.
