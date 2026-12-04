# T-216 — Панель Studio OS (`GET /studio`, знания, профили, SBOM) и расширение i18n (`44 × 10 = 440`)

Статус: done

## Зона файлов

- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tests/project-viewer-ui-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tasks/T-216-viewer-studio-panel.md`

## Приёмка

- В `scripts/project-viewer.ps1` добавлен защищённый endpoint `GET /studio` (`Get-StudioStatus`), возвращающий версию Studio OS, статистику локальной и федеративной БЗ (без утечки путей хоста), каталог из 9 стековых профилей, метаданные цепочки поставок (`CycloneDX 1.5`) и параметры готовности релиза (`specStatus`, `mcpToolsCount`, `10` локалей, `18` тем).
- В `scripts/project-viewer.html` добавлена панель `<section id="studio-section">` («Знания и цепочка поставок»), функция `renderStudioPanel()` (с `<bdi>` для RTL) и 6 новых ключей локализации во всех 10 языковых пакетах (`44` ключа × `10` локалей = `440` строк).
- Тесты `tests/project-viewer-ui-regressions.ps1`, `tests/project-viewer-regressions.ps1`, синтаксическая проверка `node --check` и `df gate -Quick` проходят без ошибок.
