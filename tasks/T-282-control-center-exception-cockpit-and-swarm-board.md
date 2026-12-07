# T-282 — Exception-First Cockpit, Live Swarm Board, SVG-аналитика и Карантин скиллов в DF Control Center

Статус: done

## Цель

Обновить интерфейс `DF Control Center` (`control-center/`) до полноценного «5-секундного» операционного кокпита роя, обеспечивающего наглядное управление парком ИИ, минимальное время внимания владельца (`OAR <= 8 мин`) и защиту базы знаний/скиллов от отравления (`OWASP ASI06`).

## Ключевые механизмы и доноры

- **Exception-First UX & Derived-Only Status (`OrchestratorInc/agent-orchestrator`, `humanlayer/humanlayer`, `BloopAI/vibe-kanban`):** отображаемый статус **никогда** не сохраняется как ручное поле — вычисляется строго на чтении из `ARBITER` events. Первая полоса экрана — `Exception Queue` (`Needs You`, `UNKNOWN_EFFECT`, конфликт/просрочка ревью, бюджетный лимит); группировка по 4 полосам (`Working`, `Needs You`, `In Review`, `Ready to Merge`). Кнопка `Approve` активна **только** при совпадении видимого дайджеста с актуальным `H/B/M/S`.
- **Anti-Rubber-Stamp Badges & Honest ETA (`WorkBuddy ORCHESTRA v3.0`):** WCAG 2.2 AA бейджи происхождения фактов с формой и текстом (`Agent Claimed`, `Provider Receipt`, `Owner Attested`, `Independent Verified`, `Unknown`), панель `Why` с цепочкой событий/правил, строгий запрет фейковых `% complete` при отсутствии базового плана (`NOT_ESTIMABLE`), расчёт и отображение `OAR` и `CPAO`.
- **Full Fleet Analytics & Live Swarm Board:** интерактивный Live Swarm Board (`1..20+` параллельных слотов включённых `🟢` ИИ + слайс `Lead Write-Capable`), фильтрация телеметрии (`Сегодня | 7д | 30д | Всё время`), SVG-лидерборд моделей, графики динамики токенов/₽/USD/экономии кэша, Donut каналов `IDE/API/CLI`, матрица Heatmap `Модель × Домен` и таблица с экспортом CSV/JSON.
- **4-Stage Skill Quarantine & Anti-Poisoning Dual-KB (`snyk/agent-scan`, `WorkBuddy ORCHESTRA v3.0`, `Gemini-4-Hydrogen §7.3, §9.1`):** скиллы проходят стадии `QUARANTINE` (автоскан на BiDi Unicode, скрытый curl, rule-override) -> `CANDIDATE` (1-shot sandbox replay) -> `ACTIVE` (`reuse >= 3` + подтверждённый прирост) -> `DEPRECATED`; повторный баг (`recurrence >= 2`) блокирует закрытие без структурного барьера (связка с `T-287`). Отображение реестров `BUGS/IMPROVEMENTS` из `refs/arbiter/state` (`P0` = `RELEASE_BLOCKED`) и быстрая навигация к блокерам (`Ctrl+K` / `Ctrl+J`).

## Зона файлов

- `control-center/src/modules/fleet-cockpit.mjs`
- `control-center/src/modules/skill-quarantine.mjs`
- `control-center/src/ui/views/exception-queue.mjs`
- `control-center/src/ui/views/swarm-board.mjs`
- `control-center/src/ui/views/fleet-analytics.mjs`
- `control-center/src/ui/views/operations-views.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/test/control-center.test.mjs`
- `tasks/T-282-control-center-exception-cockpit-and-swarm-board.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- При изменении `head_sha` ветки PR кнопка `Approve` в UI автоматически блокируется с требованием обновления дайджеста и свежего ревью.
- Попытка загрузить скилл со скрытым BiDi-символом или командой внешней эксфильтрации оставляет его в `QUARANTINE` и не допускает в `ctxpack.json`.
- `npm run build` и `npm test` в `control-center/` проходят в изолированном плагине без внешней зависимости от `worktree` или секретов.
