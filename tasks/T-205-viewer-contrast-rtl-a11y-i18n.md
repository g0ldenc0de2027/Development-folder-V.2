# T-205 — Viewer WCAG 2.2 AA Contrast, RTL Charts/Bidi, A11y & Honest i18n

Статус: done

## Зона файлов

- `tasks/T-205-viewer-contrast-rtl-a11y-i18n.md`
- `scripts/project-viewer.html`
- `scripts/project-viewer.ps1`
- `tests/project-viewer-ui-regressions.ps1`

## Приёмка

- CSS-переменные `--vel-*` и `--vel-heat-ink` определены явно для `light`, `dark` (`data-theme`) и `prefers-color-scheme:dark`; все ячейки `.heat-3`/`.heat-4` проходят WCAG 2.2 AA (`>= 4.5:1`).
- `applyUiPrefs()` перерисовывает canvas остатка работ при смене темы/палитры и обновляет отрендеренные виджеты при смене языка.
- Улучшена доступность (A11y): `role="group"` и `role="button"`/`aria-pressed`/`.vel-bar:focus-visible` для интерактивного графика, `aria-live="polite"` на `#vel-hour-detail`, `tabindex="0" role="region"` на таблицах, `scope="col"` в `#list-view` и `#vel-heatmap`.
- Для RTL-режима (`ar`) `.vel-svg` и `.vel-heatmap` сохраняют `direction: ltr` и выравнивание по центру, а метки задач обёрнуты в `<bdi>`.
- Все 18+ жёстко заданных вызовов `'ru'`/`'ru-RU'` в JS заменены на `uiLocale()`; названия дней недели heatmap и ключевые элементы интерфейса локализованы across all 10 locales (38 ключей, 380 строк).
- В `scripts/project-viewer.ps1` сравнение route-токена переведено на `CryptographicOperations::FixedTimeEquals` и добавлена блокировка UNC/`not local drive` в `entry.roots`.
- Пройдены `project-viewer-ui-regressions.ps1`, `project-viewer-regressions.ps1`, `df-mcp-regressions.ps1`, `df gate -Quick`, `df task scope`, `df doctor -Release` и hosted CI (включая `node --check`).
