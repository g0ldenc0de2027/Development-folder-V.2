# T-507 — Premium UI/UX Polish (a11y/Escape/Focus/Race), Desktop KB Isolation & Project Viewer Stale Banner

Статус: done

## Зона файлов

- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/app-modals.mjs`
- `control-center/test/control-center.test.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `scripts/project-viewer.html`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-507-ui-polish-desktop-viewer.md`

## Приёмка

- `DSK-UI-01`: в `app.mjs` `Escape` при фокусе в `input`/`textarea`/`select` внутри открытой модалки не блюрит поле, а закрывает модалку с первого нажатия; вне модалки прежнее поведение blur сохранено.
- `DSK-UI-02`: все 9 модалок (`pricingModal`, `addProviderModal`, `createAiTicketModal`, `newV2TaskModal`, `addExtensionModal`, `projectPlanModal`, `todoImportModal`, `artifactModal`, `confirmModal`) получили `role="dialog"`, `aria-modal="true"` и уникальный `aria-labelledby` на заголовок; добавлены перенос фокуса в модалку при открытии и возврат фокуса на элемент-инициатор при закрытии.
- `DSK-UI-03`: `callTodo` применяет `state.todo.data`, обновляет сводку и вызывает `render()` только для latest-запроса (`mySeq === todoCallSeq`), включая мутации, а не только `query`.
- `DSK-UI-04`: стрелочная навигация `ArrowLeft`/`ArrowRight` по вкладкам оператора вынесена в достижимую ветку `keydown` вне `Ctrl+K`/`Escape`.
- `DSK-DESK-01`: в `desktop/src/main.mjs` фильтрация `classification` переведена на allowlist (`portfolio-general`; legacy-записи без поля совместимы, `confidential`/`internal`/`project-confidential`/неизвестные отклоняются); `scope:'local'` отклоняется без совпадающего `originProjectId`. Матрица тестов расширена кейсами на `confidential`, `internal`, неизвестный класс и `local` без/с чужим `originProjectId`.
- `DSK-PV-01`: в `scripts/project-viewer.html` добавлен явный баннер устаревшего снимка `#project-stale-banner` (`role="status"`), показываемый при `project.stale === true`, с RU/EN i18n и покрытием в `tests/project-viewer-regressions.ps1`.

## Проверки

- Целевые команды (`npm --prefix control-center run verify`, `npm --prefix desktop test`, `tests/project-viewer-regressions.ps1`, `tests/project-viewer-ui-regressions.ps1`) и сборка `control-center/dist/app.html` не выполнены в изолированной сессии: sandbox-local блокирует запуск `pwsh` ошибкой `windows-acl workspace grant failed: SetNamedSecurityInfoW failed (Win32 5)` до выполнения команды.
