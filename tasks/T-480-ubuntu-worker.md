# T-480 — Validate npm inputs and isolate Ubuntu Local CI workers

Статус: in_progress

## Зона файлов

- `scripts/local-ci/control.mjs`
- `scripts/local-ci/install.mjs`
- `scripts/local-ci/offline.test.mjs`
- `scripts/local-ci/ubuntu-inputs.mjs`
- `scripts/local-ci/ubuntu-run.ps1`
- `tests/local-ci-ubuntu-smoke.ps1`
- `tasks/T-480-ubuntu-worker.md`

## Приёмка

- LCI-02. Проверить байты Git и все уровни дерева npm до создания тома. Для пилота поддерживаются lockfile v2/v3, реестр npm, SHA-512, semver без локальных источников, без корневых workspaces и алиасов.
- Оба контейнера работают без capabilities и повышения привилегий, с UID 1000, read-only rootfs и ограниченными ресурсами. Сеть нужна только при установке. Исполнитель работает без сети. Отчёты ограничены 16 МиБ каждый.
- Запустить `node --test "scripts/local-ci/*.test.mjs"`. Отдельно на Windows с Docker Desktop запустить `pwsh -NoProfile -File tests/local-ci-ubuntu-smoke.ps1 -Image <локальный sha256:ID> -ChromeProfile <путь к утверждённому chrome.json>`. Проверить npm ci на публичном пакете, UTF-8, ограничения, выгрузку и очистку. Синтетическое покрытие не является допуском продукта.
- Проверить фактический lockfile пилота без установки. Повторно подтвердить профиль перед применением к рабочему проекту. Установка не ограничивает исходящий трафик сетевым фильтром.
