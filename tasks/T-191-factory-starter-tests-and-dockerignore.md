# T-191 — Add starter unit tests and .dockerignore across all 5 df new stack profiles

Статус: in_progress

## Зона файлов

- `tasks/T-191-factory-starter-tests-and-dockerignore.md`
- `scripts/lib/ProjectFactory.psm1`
- `tests/df-factory-regressions.ps1`

## Приёмка

- `scripts/lib/ProjectFactory.psm1` добавляет стартовые unit-тесты и `.dockerignore` для всех 5 стековых профилей (`tests/index.test.ts`, `tests/test_app.py`, `cmd/server/main_test.go`, `test/main_test.dart`, `.dockerignore`), а также команды проверки профилей в генерируемый `README.md`.
- `tests/df-factory-regressions.ps1` проверяет наличие и формат (LF UTF-8 без BOM) всех новых стартовых файлов, отсутствие утечек Control Plane и целостность `README.md`.
- Все локальные и hosted `quality-gate` проверки и `df doctor -Release` зелёные.
