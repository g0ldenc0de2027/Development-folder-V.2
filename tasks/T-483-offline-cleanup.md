# T-483 — Track and reclaim offline worker slots after confirmed termination

Статус: in_progress

## Зона файлов

- `scripts/local-ci/offline.mjs`
- `scripts/local-ci/offline-lifecycle.mjs`
- `scripts/local-ci/offline-matrix.mjs`
- `scripts/local-ci/offline-guest.mjs`
- `scripts/local-ci/offline.test.mjs`
- `docs/local-ci-offline.md`
- `tasks/T-483-offline-cleanup.md`

## Приёмка

- LCI-06, первая часть. Исправить пути с кириллицей и !, канонизацию гостевого каталога, гонку при обходе кеша и обработку ссылок.
- Сбой запуска Windows Sandbox без PID освобождает слот. Проверять остановку даже при отсутствии результата. Не превращать гостевой PASS в подтверждённый результат. При неопределённости сохранять слот.
- При тайм-ауте Docker остановить только контейнер с точным именем и меткой на том же локальном движке. Проверять отсутствие после удаления.
- Выполнить `node --test "scripts/local-ci/*.test.mjs"`. На Docker Desktop проверить два соседних контейнера и тайм-аут клиента с продолжающим работать процессом. Windows Sandbox проверяется симуляцией, реальная аттестация остаётся открытой.
- Отдельные задачи остаются для структуры комплектов, Flutter, cmd/bat и матрицы профилей.
