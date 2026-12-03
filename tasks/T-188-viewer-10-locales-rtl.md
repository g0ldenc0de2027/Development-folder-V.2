# T-188 — Activate all 10 Rule 15 UI locales and RTL layout in project-viewer

Статус: in_progress

## Зона файлов

- `tasks/T-188-viewer-10-locales-rtl.md`
- `scripts/project-viewer.html`
- `tests/project-viewer-ui-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## Приёмка

- В `scripts/project-viewer.html` активированы все 10 языковых пакетов по Правилу 15 (`ru`, `en`, `zh-Hans`, `hi`, `es`, `ar` RTL, `fr`, `bn`, `pt-BR`, `de` — 29 ключей × 10 языков = 290 строк) и добавлены RTL-стили для `html[dir="rtl"]`.
- `tests/project-viewer-ui-regressions.ps1` проверяет отсутствие `disabled` в `#ui-lang`, наличие 10 опций, `active: true` для всех 10 локалей (с `dir: 'rtl'` для `ar`), CSS для RTL и 100% паритет 29 ключей во всех 10 языках.
- Документация (`docs/studio-v3-guide.ru.md`, `docs/studio-v3-guide.en.md`, `docs/handoff.md`, `spec/СОСТОЯНИЕ.md`) синхронизирована, все проверки зелёные.
