# T-400 — Fix modal/drawer click propagation bug in Control Center UI

Статус: in_progress

## Зона файлов

- `tasks/T-400-fix-modal-click-propagation.md`
- `tasks/T-399-todo-planner-premium-polish.md`
- `tasks/INDEX.md`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/test/todo-planner.test.mjs`

## Приёмка

- Удалены все inline `onclick="event.stopPropagation()"` из модалок, command palette и drawers (`app.mjs`, `command-palette.mjs`, `delivery-views.mjs`, `operations-views.mjs`), которые перехватывали всплытие кликов до `document.addEventListener('click', ...)` и блокировали кнопки `Подтвердить`, `Отмена` и `✕`.
- В делегированном обработчике кликов (`app.mjs`) добавлена проверка `if (btn.classList.contains('backdrop') && ev.target !== btn) return;`, чтобы клики по `.backdrop` закрывали окно только при клике по самому фону.
- В `callTodo` (`app.mjs`) исправлено обновление `hotkeyStatus`, даже если `state.todo.data` ещё не был инициализирован.
- В `control-center/test/todo-planner.test.mjs` добавлен регресс-тест на отсутствие `onclick=` в `control-center/src/ui/**` и наличие backdrop guard; `npm run build` и `npm test` проходят без ошибок.
