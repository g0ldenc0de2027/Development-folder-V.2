# T-303 — Проверка дрейфа активных правил GitHub

Статус: in_progress

## Зона файлов

- `.github/workflows/github-rules-drift.yml`
- `docs/github-workflow.md`
- `scripts/github/verify-settings.ps1`
- `tests/github-merge-regressions.ps1`
- `tasks/T-303-github-rules-drift.md`

## Приёмка

REPO-SEC-05. Отдельный GitHub Actions workflow проверяет действующие правила main ежедневно и по ручному запуску на main. Проверка сравнивает ответ GitHub с закреплённой политикой, включая условия PR, обязательный quality-gate и источник его статуса. Расхождение или недоступный ответ приводят к ненулевому коду. Задание использует стандартный GITHUB_TOKEN с чтением и не запрашивает административный секрет. Полная проверка настроек репозитория остаётся отдельной командой владельца.

## Доказательства

На Windows 11 26H2 проверены действующие правила через GitHub API. Режим `-ActiveMainRulesOnly -RequireStatusCheck` вернул `GITHUB_ACTIVE_MAIN_RULES=PASS`. Публичный запрос без токена вернул пять активных правил. Полный режим владельца вернул `GITHUB_SETTINGS_AUDIT=PASS_WITH_RECORDED_LIMITS` с прежними ограничениями покрытия сканирования секретов.

`tests/github-merge-regressions.ps1` проверяет многостраничный ответ, изменение числа одобрений, конфликт источников статуса, отказ API и недоступность списка исключений при полной проверке. Закреплённый actionlint 1.7.12 принял workflow. Ручной hosted-прогон и срабатывание расписания доступны после интеграции в main.
