# T-473 — Preserve AI ticket manifests during failed and concurrent updates

Статус: in_progress

## Зона файлов

- `tasks/T-473-ticket-integrity.md`

- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/test/control-center.test.mjs`

## Приёмка

- Проверить наличие исполнителя до записи при немедленном запуске. Различать ошибку записи, журнала и запуска, включая отсутствие PID. Проверить чтение задания отдельным тестовым процессом PowerShell.

- Повреждённый JSON и некорректные коллекции не перезаписываются при добавлении и удалении.
- Конкурирующие клиенты Control Center используют общую блокировку. Дублирующий ID принимается один раз.
- Проверить сохранение метаданных и инструкций до передачи пути исполнителю, без запуска реальных ИИ.
