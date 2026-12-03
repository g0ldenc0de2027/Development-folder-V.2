# Handoff — Development Folder V2

## Текущее состояние репозитория

- **Этап 0 и Этап 1 (`W1-A`, `W1-B`, `W1-C`) завершены:**
  - Переносимые Git-хуки (`install-portable-hooks.ps1`, `.githooks/*`) работают без привязки к локальному корню, scope-guard проверяет точные границы веток `T-NNN`, все 40-символьные ревизии и идентичность коммиттера проверяются как локально, так и на hosted CI.
  - Локальный просмотрщик [руководства](project-viewer.md) (`scripts/project-viewer.ps1` + `project-viewer.html`) включает модуль **Worklog & Velocity (`VEL-01`)** (`GET /velocity`, почасовые и подневные графики, теплокарта `24×7`, эталоны `S/M/L/XL`, Калибратор планирования с экспортом JSON/Markdown), а также опциональный CLI синхронизации CI-телеметрии (`scripts/sync-project-ci-telemetry.ps1`).
  - Локальная БЗ (`scripts/kb.ps1`) переведена на нативный `GetFileInformationByHandle` по умолчанию, блокирует UNC/device пути в `doctor`, строгие `\z`-якоря, чистый LF JSON на stdout и находит `.etalon.json` в админ-корне из linked worktrees.
- **Гигиена рабочего пространства (`W2-A`):** старые закрытые worktrees и ветки вычищены, loose-объекты Git упакованы, админ-корень содержит только канонические `.git`, `.worktrees`, `.etalon.json` и `00-ОТКРОЙТЕ-РАБОЧЕЕ-ДЕРЕВО.md`.
- **Контур Development Folder V3 (Studio OS, релизный срез `1.0.0-v3.8`) развёрнут поверх V2:**
  - Единый портативный CLI `scripts/df.ps1` (`help`, `version`, `doctor` вкл. `-Deep` и `-Release`, `task new|list|scope|audit|gc`, `kb`, `gate`, `pr`, `viewer`, `mcp`, `agents`, `new`, `handover`, `backup`, `deps`, `profile`) закрывает полный цикл ведения и сдачи заказов.
  - Нативный движок **Dual-KB 2.0** (`scripts/lib/KbIndex.psm1`, SQLite FTS5) поддерживает темпоральные окна, граф зависимостей, `Mental Models` с `derivedFrom`, `accept`/`promote` и межпроектную изоляцию ACL; все **23** локальные записи `knowledge/catalog.json` подтверждены в статусе `accepted` (`T-179`).
  - **Control Plane `df-mcp` и фабрика `df new`:** stdio JSON-RPC 2.0 сервер (`scripts/df-mcp.ps1`, **16** инструментов вкл. `doctor_report`, `backup_verify`, `profiles_catalog`, `project_scaffold_preview`, `task_gc_preview`, `agents_sync_preview` + живая самопроверка `df mcp smoke`), генератор тонких адаптеров `df agents sync`, фабрика полиглот-репозиториев `df new` (5 профилей, `C1–C3`, NDA, `mise.toml`, `.devcontainer`), санитизированный экспорт `df handover`, верифицированный бэкап `df backup`, аудит карантина зависимостей `df deps audit` и параллельный `quality-gate` на все **29** регрессионных наборов (`T-181`/`T-182`).
  - **UI и двуязычная документация:** `scripts/project-viewer.html` реализует 18 цветовых схем WCAG 2.2 AA (`system|light|dark` × 9 акцентов), все **10** локалей Правила 15 (включая `ar` RTL, `290` переведённых строк) и автообновление; руководства пользователя ведут к [RU-справке](studio-v3-guide.ru.md) и [EN-справке](studio-v3-guide.en.md).
- **Актуальные ревизии, проверки и интеграция:**
  - Текущие PR, ревизии и ревью отслеживайте в [списке PR V2](https://github.com/g0ldenc0de2027/Development-folder-V.2/pulls).
  - Прогоны CI сверяйте в [GitHub Actions V2](https://github.com/g0ldenc0de2027/Development-folder-V.2/actions) по точному SHA коммита.
  - Перед любым merge соблюдайте [штатный GitHub workflow](github-workflow.md) и проверяйте кортеж через `scripts/github/check-squash-preflight.ps1`.

## Исторический Handoff (архив ключевых этапов)

- **Локальная БЗ и политика (`T-004`, `T-011`, `T-014`, `T-031`, `T-032`, `T-161`):** пакет `rules/` закреплён по SHA-256 через `rules/policy-lock.json`; целевой контур портфельной БЗ `v0.5.0` описан в [spec/portfolio-kb-agent-workflow.md](../spec/portfolio-kb-agent-workflow.md) в статусе `DRAFT / NOT READY`.
- **Безопасность Git и maintenance (`T-162`, `T-163`, `T-164`, `T-165`):** `invoke-git-maintenance.ps1` и `pre-auto-gc` выполняют fail-closed all-object secret scan до сборки мусора; `--no-replace-objects` блокирует подмену истории `refs/replace/`.
- **Просмотрщик и аналитика (`T-051`, `T-101`, `T-103..T-128`, `T-154`, `T-155`, `T-166`, `T-167`):** реализованы локальный трекер очереди, журнал решений владельца, динамика остатка, сценарный прогноз дат, учёт стоимости RUB/USD, опциональный курс ЦБ РФ и мониторинг темпа Worklog & Velocity.
- **Политика доверия no-App (`T-002`):** владелец является корнем доверия в публичном репозитории; PR не вливаются без явного подтверждения владельца и зелёного `quality-gate` на текущей паре base/head.
