# T-171 — Доступность (WCAG), статус evidence и кэширование панели (`A30-P2-12`, `A30-P2-16`)

Статус: in_progress
Источник: волна `W2-B` / Вариант 1 (`A30-P2-12`, `A30-P2-16`).

## Зона файлов

- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-171-viewer-a11y-evidence-and-cache.md`

## Приёмка

- В `scripts/project-viewer.ps1` функция `Get-Summary` вычисляет `unlinkedAssignments` однократно вне цикла по проектам; при настроенном `evidenceSnapshotPath` в сводке проекта возвращается `evidence = @{ state = ... }`; `GET /period` использует `Read-CachedProjectHistory` с проверкой `Assert-PlainPath`, ключом `(Length, LastWriteTimeUtc.Ticks, SHA256)` и сбросом кэша при `POST /refresh`.
- В `scripts/project-viewer.html` в тёмной теме `--progress-lightness` повышена до `58%` для контраста WCAG 2.1 SC 1.4.11; статус `evidence` отображается в `#sources`, `#notice` и `renderOwnerQueue`; в `openCard` зарезервирован контейнер `.owner-decisions` до загрузки версий; основное содержимое обёрнуто в `<main>`, `#list-view` снабжён `tabindex="0"`, `role="region"` и `aria-label`; в `renderPeriod` используется `labels[gap.eventType]`; формулировки унифицированы на «Вы».
- Проверки `tests/project-viewer-regressions.ps1` (включая AST-инварианты и новые тесты), `tests/project-cbr-fx-regressions.ps1`, `tests/project-velocity-regressions.ps1` и `tests/quality-gate-regressions.ps1` пройдены локально и в CI.
