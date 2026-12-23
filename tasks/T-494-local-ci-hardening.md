# T-494 — Harden Local CI Studio UI, installer path/symlink safety, admission canonical hashing, and control CLI option guard (LCI-07, LCI-08, LCI-P2-1, LCI-P2-3)

Статус: done

## Зона файлов

- `scripts/local-ci/studio.html`
- `scripts/local-ci/install.mjs`
- `scripts/local-ci/admission.mjs`
- `scripts/local-ci/control.mjs`
- `scripts/local-ci/t494-local-ci-hardening.test.mjs`
- `tasks/T-494-local-ci-hardening.md`

## Приёмка

- LCI-07 (`scripts/local-ci/studio.html`): state-preserving refresh (не стирает `data`/UI при временной 409 или сетевой ошибке), автообновление не умирает и не крадёт фокус, явное `disabled`-состояние во время выполнения запроса, безопасное форматирование `resources` для отсутствующих/неконечных значений.
- LCI-08 (`scripts/local-ci/install.mjs`): каноническое сравнение путей/регистра диска на Windows (`realpathSync.native`), обнаружение битых симлинков (`lstatSync` до `existsSync`), безопасная очистка/откат частично записанных файлов без побочных эффектов host `npm`.
- LCI-P2-1 (`scripts/local-ci/admission.mjs`): каноническая сериализация JSON с рекурсивной сортировкой ключей в `fingerprint()`, детерминированная сортировка `checks` по `id` до вычисления digest, защита от `null`/не-объекта в `afterMerge`, защита от double-fault при отказе fallback `adapter.lookup(key)` в `reconcile()` (возврат `'UNKNOWN'`).
- LCI-P2-3 (`scripts/local-ci/control.mjs`): строгая проверка `typeof option === 'string'` до `/^[-a-z0-9]+$/.test(option)` (исключает приведение `undefined` к `'undefined'`).
- Примечание по порядку rebase: файлы `studio.html`, `install.mjs`, `admission.mjs`, `control.mjs` пересекаются с открытыми черновиками `#413`, `#421–#423`, `#427`, `#429` — PR изолирован в отдельной ветке.
- Проверки: `node --test scripts/local-ci/*.test.mjs`, `tests/df-architecture-checks.ps1`, LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
