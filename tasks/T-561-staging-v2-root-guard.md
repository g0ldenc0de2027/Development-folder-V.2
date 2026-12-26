# T-561 — Fix `wave2-live-dispatch.test.mjs` Staging `ENOENT` & Tighten `T-524` Class Guard

- **Статус**: `done`
- **Ветка**: `task/T-561-staging-v2-root-guard`
- **Цель**: Исправить падение `install-control-center.ps1` в изолированной staging-директории (`wave2-live-dispatch.test.mjs:24` `ENOENT` на `../../contracts/dialog.v1.schema.json`) за счёт поддержки `process.env.DF_CONTROL_V2_ROOT` и закрыть пробел в regex `T-524 class guard` (`contract-schema-parity.test.mjs`), который пропускал `new URL('../../subpath', ...)` и `path.join(..., '../../subpath')`.

## Зона файлов

- `tasks/T-561-staging-v2-root-guard.md`
- `tasks/INDEX.md`
- `control-center/test/contract-schema-parity.test.mjs`
- `control-center/test/wave2-live-dispatch.test.mjs`

## Критерии приёмки

- [x] `T-524 class guard` в `contract-schema-parity.test.mjs` ловит `new URL('../../contracts/...')`, `path.join(HERE, '../../contracts/...')` и проходит self-check.
- [x] RED-доказательство: до правки `wave2-live-dispatch.test.mjs` тест `contract-schema-parity.test.mjs` падает с указанием на `wave2-live-dispatch.test.mjs`.
- [x] GREEN: `wave2-live-dispatch.test.mjs` читает `dialog.v1.schema.json` через `process.env.DF_CONTROL_V2_ROOT` с fallback на `path.resolve(HERE, '../..')`.
- [x] Проверка в реальном изолированном staging-каталоге без родительской папки `contracts/` проходит (`DF_CONTROL_V2_ROOT=<worktree>`).
- [x] Класс сбоя заблокирован через `ac.cmd capture` / `ac.cmd lock`.
- [x] `control-center` тесты, `verify-task-scope.ps1`, `quality-gate.ps1` и Hosted CI зелёные.
