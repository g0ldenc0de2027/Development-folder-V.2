# T-542 — Fix `DF_CONTROL_V2_ROOT` in `improvement-journal-automation.test.mjs` & Strengthen `T-524` Staging Class Guard

Статус: done

## Цель

Устранить падение `2/432` тестов внутри staging-каталога `scripts/install-control-center.ps1` (`df-control-center.run.<hash>/staging`):
1. В `control-center/test/improvement-journal-automation.test.mjs:10` заменить `path.resolve(CC_ROOT, '..')` на `process.env.DF_CONTROL_V2_ROOT ? path.resolve(process.env.DF_CONTROL_V2_ROOT) : path.resolve(CC_ROOT, '..')`.
2. Усилить существующий class-guard `T-524` в `control-center/test/contract-schema-parity.test.mjs`, чтобы он ловил и двухшаговый `path.resolve(CC_ROOT, '..')`, и требовал именно `process.env.DF_CONTROL_V2_ROOT` (а не голое упоминание строки `DF_CONTROL_V2_ROOT` в окружении дочернего процесса).

## Зона файлов

- `tasks/INDEX.md`
- `tasks/T-542-staging-v2-root-test-guard.md`
- `control-center/test/improvement-journal-automation.test.mjs`
- `control-center/test/contract-schema-parity.test.mjs`

## Приёмка

- Red→Green: усиленный `T-524` сначала падает на `improvement-journal-automation.test.mjs`, после фикса проходит.
- `node --test test/contract-schema-parity.test.mjs test/improvement-journal-automation.test.mjs test/architecture-guards.test.mjs` → PASS.
- `install-control-center.ps1 -Force -StopRunningServer` проходит `432/432` тестов внутри staging-каталога без единого падения.
