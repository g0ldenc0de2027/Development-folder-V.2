# T-472 — SKILLS and RULES — реестр навыков и правил DF

Статус: in_progress

## Зона файлов

- `control-center/scripts/build-ui.mjs`
- `control-center/scripts/skills-rules.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/src/ui/views/operator-desk-view.mjs`
- `control-center/src/ui/views/skills-rules.mjs`
- `control-center/test/operator-desk-wave2.test.mjs`
- `scripts/install-control-center.ps1`
- `skills-and-rules/skills.json`
- `tasks/T-472-skills-rules.md`

## Приёмка

- В режиме оператора доступны поиск, чтение, создание и редактирование, экспорт, удаление с подтверждением и отменой.
- Локальные переключатели формируют текст задания из сохранённых записей. Изменённый текст требует повторного включения. Черновики владельца 9–11 не активируются.
- Не менять общий канон из браузера. Выгрузка предложения не публикует его автоматически. Передать выбранные записи в форму AI-тикета. Создание и запуск требуют отдельных действий оператора.
- Проверить integrity восьми исходных файлов, отрицательные сценарии, сборку, изолированную установку и повторное открытие интерфейса.
