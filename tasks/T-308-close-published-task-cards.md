# T-308 — Закрытие опубликованных карточек T-294, T-295 и T-296

Статус: in_progress

## Зона файлов

- `tasks/T-294-backup-publication.md`
- `tasks/T-295-cli-json-contract.md`
- `tasks/T-296-control-center-provenance.md`
- `tasks/T-308-close-published-task-cards.md`

## Приёмка

- Для трёх карточек подтверждены слияние, точные SHA журнала CI и соответствие дерева squash проверенному дереву.
- Каждая карточка содержит статус `merged`, ссылку на PR и job, head, base, протестированный merge-result и опубликованный squash.
- Штатный `df task audit -Json` в чистой ветке исправления не обнаруживает устаревших статусов. Исторические результаты локальных проверок сохранены.
