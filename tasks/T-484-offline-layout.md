# T-484 — Preserve nested project files and run Flutter test suites in offline kits

Статус: in_progress

## Зона файлов

- `scripts/local-ci/offline.mjs`
- `scripts/local-ci/offline-tools.mjs`
- `scripts/local-ci/offline-guest.mjs`
- `scripts/local-ci/offline-matrix.mjs`
- `scripts/local-ci/offline.test.mjs`
- `docs/local-ci-offline.md`
- `tests/local-ci-layout-smoke.ps1`
- `tasks/T-484-offline-layout.md`

## Приёмка

- LCI-06, часть 2. Поддержать относительные пути с вложенными файлами в prepare и госте. Проверить сохранение содержимого, коллизии регистра, ссылки и конфликты каталога с файлом.
- Flutter запускает стандартный поиск тестов. Существующий плоский комплект с явным одиночным тестом маркируется legacy-probe. Нельзя использовать его команду для вложенных комплектов.
- Поддержать фильтр матрицы по списку профилей. До начала выполнения проверить все выбранные манифесты, не смешивать SDK разных сред.
- Выполнить `node --test "scripts/local-ci/*.test.mjs"` и тест синтетического CLI из docs/local-ci-offline.md. Настоящий Flutter SDK и Windows cmd/bat требуют отдельного испытания.
