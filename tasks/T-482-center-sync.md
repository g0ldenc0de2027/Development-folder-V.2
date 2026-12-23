# T-482 — Bind Local CI Center to current GitHub branch and recover worker slots

Статус: in_progress

## Зона файлов

- `scripts/local-ci/center-runtime.mjs`
- `scripts/local-ci/center.mjs`
- `scripts/local-ci/center.html`
- `scripts/local-ci/install.mjs`
- `scripts/local-ci/offline.test.mjs`
- `tasks/T-482-center-sync.md`
- `docs/local-ci.md`

## Приёмка

- LCI-05. Выбирать репозиторий по локальному origin и проверять единственный открытый PR текущей ветки. Не показывать старую сверку при смене контекста.
- Отказ без запроса к GitHub для detached HEAD и неподдерживаемых адресов. При ошибке запуска освобождать слот один раз.
- Проверить `node --test "scripts/local-ci/*.test.mjs"`, установщик и выбор проекта на двух рабочих копиях. Рабочую установку пилота не менять.
