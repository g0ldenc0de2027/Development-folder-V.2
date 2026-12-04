# T-218 — Полный словарь i18n просмотрщика (`74 × 10 = 740`), интерактивный поиск `GET /studio-kb` и телеметрия бэкапов

Статус: done

## Зона файлов

- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tests/project-viewer-ui-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-218-viewer-full-i18n-and-studio-kb.md`

## Приёмка

- В `scripts/project-viewer.ps1` исправлен подсчёт `sharedInboxPending` (`data/knowledge/inbox/*.json`), добавлена секция `backup` в `Get-StudioStatus` и добавлен защищённый endpoint `GET /studio-kb` (`Search-StudioKb`) с поддержкой локального и федеративного поиска БЗ без утечки путей хоста и с отказом HTTP 400 при пустом запросе.
- В `scripts/project-viewer.html` словарь Rule 15 расширен с 44 до **74** ключей по всем 10 локалям (**740** строк без `'` и хардкода локали), добавлена интерактивная форма `#studio-kb-form` и отображение `studio.backup` без `innerHTML`.
- Проверки `node --check`, `tests/project-viewer-ui-regressions.ps1`, `tests/project-viewer-regressions.ps1` и `df gate -Quick` проходят без ошибок.
