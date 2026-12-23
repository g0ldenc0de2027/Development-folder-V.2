# T-479 — Pin and verify Local CI Ubuntu runtime artifacts

Статус: in_progress

## Зона файлов

- `tasks/T-479-linux-image.md`
- `scripts/local-ci/ubuntu/Dockerfile`
- `scripts/local-ci/offline.test.mjs`

## Приёмка

- LCI-01. Сверить SHA-256 Node, PowerShell и Chrome до распаковки. Для deb проверить имя, версию и архитектуру. При несовпадении остановить сборку.
- Выполнить `node --test scripts/local-ci/offline.test.mjs` и собрать образ под отдельной меткой. Без сети проверить UID, версии и SQLite. Повреждённый архив должен дать ошибку.
- Обновлять пины совместно с SHASUMS256.txt Node, digest релиза PowerShell и индексом Packages Google Chrome amd64. При исчезновении версии из репозитория требуется новая проверка. Зависимости Ubuntu поступают из штатных репозиториев без фиксации снимка.
- После обновления Dockerfile пересобрать образ и заново подтвердить профиль проекта перед использованием. Рабочий образ пилота не менять в рамках этой проверки.
