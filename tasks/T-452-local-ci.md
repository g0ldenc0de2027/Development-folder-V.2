# T-452 — Автономные проверки · пилот RadarScout Pro

Статус: in-progress

## Зона файлов

- `tasks/T-452-local-ci.md`
- `tasks/INDEX.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/handoff.md`
- `docs/local-ci.md`
- `scripts/local-ci/install.mjs`
- `scripts/local-ci/queue.mjs`
- `scripts/local-ci/evidence.mjs`
- `scripts/local-ci/control.mjs`
- `scripts/local-ci/controller.test.mjs`
- `scripts/local-ci/center.mjs`
- `scripts/local-ci/center.html`
- `scripts/local-ci/build.ps1`
- `scripts/local-ci/sandbox.ps1`
- `scripts/local-ci/guest.ps1`
- `scripts/local-ci/ubuntu/Dockerfile`
- `scripts/local-ci/ubuntu-run.ps1`
- `scripts/local-ci/verify.ps1`

- `tests/df-backup-regressions.ps1`
- `tests/df-factory-regressions.ps1`
- `scripts/lib/ProjectFactory.psm1`

- `control-center/src/core/shared-kb-inbox.mjs`
- `control-center/test/shared-kb-vault.test.mjs`

## Требования и приёмка

Владелец согласовал исправление гонки T-454 K03, выявленной в CI PR 403. Один архив для одного решения при параллельном восстановлении. Только синтетические данные.

Расширение READY. Стабилизировать проверку конкурентного восстановления, генерировать локальный запуск всех профилей df new из общего каталога команд. Проверить точную ревизию, отказ и повторный запуск. Без выпуска.

Владелец согласовал READY пилота 20.12.2026. Установить профиль из проверяемого набора исходников в отдельный локальный каталог проекта. Без переноса пользовательских данных и секретов. Проверить идемпотентность установки, отказ от перезаписи чужих файлов, журнал заданий, привязку отчётов к SHA и сверку GitHub. Пилот не меняет обязательные серверные проверки и порядок выпуска.
