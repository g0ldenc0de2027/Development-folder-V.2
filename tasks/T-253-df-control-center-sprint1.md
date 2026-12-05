# T-253 — DF Control Center v1.0.0 (Flagship Unified Control Plane)

Статус: in_progress

## Цель

Создать флагманский модульный центр управления `DF Control Center` (`v1.0.0`, режимы `global` и `aux_pane` в Antigravity) для управления всей Папкой разработчика, Базой знаний и мультиагентным флотом с безболезненным расширением без переписывания оболочки:
- 11 активных разделов в 4 доменных группах (`Пульт и ИИ-Флот`, `Конвейер и PR`, `Инженерия V2`, `Расширения`), палитра быстрого доступа `Ctrl+K` и сохранение фокуса/скролла при фоновом обновлении;
- открытый реестр ИИ и IDE (`Antigravity` с живыми квотами 20 моделей, `ChatGPT / Codex` с `models_cache.json`, `Claude Code`, 10 подключаемых ИИ/IDE + форма регистрации новых);
- полная аналитика токенов, кэш-экономии и тарифов (`Сегодня / 7д / 30д / Всё время` + 14-дневный SVG-график + редактор цен);
- живые инженерные модули `Development folder V.2`: Фабрика проектов (`df new`), `Spec / Deps / SBOM / Quality Gate`, `KB + KB2` поиск/индекс, `Backups & Handover` и декларативная `Zero-Code Студия Расширений` (`config/control-center/extensions.json`).

## Зона файлов

- `.gitignore`
- `config/control-center/extensions.json`
- `control-center/**`
- `scripts/install-control-center.ps1`
- `tasks/T-253-df-control-center-sprint1.md`

## Приёмка

- Все 11 модулей активны, уникальны по ID и инструментам, проходят контрактные и stdio MCP E2E тесты (`npm test`).
- Декларативный манифест `config/control-center/extensions.json` валиден как JSON и позволяет добавлять новые команды `df` без изменения UI-кода.
- Нулевое число локальных путей хоста в файлах репозитория (`HOST_PATH_HITS=0`), успешный `WORKTREE-AUDIT=PASS`.
