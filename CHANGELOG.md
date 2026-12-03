# Changelog

Все заметные изменения Development Folder V2 / Studio OS V3 фиксируются здесь.

## Unreleased

- Изменения после релиза `1.0.0-v3.6`.

## 1.0.0-v3.6 — 2026-12-03

### Studio OS V3 CLI и Control Plane (`T-172`..`T-185`)
- Реализован единый портативный CLI `scripts/df.ps1` (`scripts/df.cmd`, версия `1.0.0-v3.6`) с **15** командами (`help`, `version`, `doctor`, `task`, `kb`, `gate`, `pr`, `viewer`, `mcp`, `agents`, `new`, `handover`, `backup`, `deps`, `profile`) и унифицированным JSON-выводом `-Json`.
- Добавлена диагностика `df doctor -Deep` (7 подсистем: `runtime`, `worktreeAudit`, `kbDoctor`, `kbCheck`, `mcpSmoke`, `depsAudit`, `agentsSync`) и релизный контроль `df doctor -Release` (11 fail-closed проверок, включая `versionParity`, `changelogEntry`, `guidesParity`, `kbReleaseReady`).
- Добавлена безопасная очистка задач `df task gc [-IncludeMergedWorktrees] [-DryRun]` с проверкой squash-эквивалентов через `git cherry`, защитой активных/нечистых worktrees и карантина (`config/worktree-quarantine.json`).
- Развёрнут локальный stdio JSON-RPC 2.0 MCP-сервер `df-mcp` (`scripts/df-mcp.ps1` + `scripts/lib/DfMcp.psm1`, версия `1.0.0-v3.6`) с **10** инструментами (`project_brief`, `kb_recall`, `kb_graph`, `kb_capture_draft`, `task_get_context`, `gate_run`, `task_list`, `deps_audit`, `profile_list`, `handover_preview`) и живой самопроверкой `df mcp smoke -Json`.
- Добавлен генератор тонких ИИ-адаптеров `df agents sync` (`CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/00-core.mdc`) с привязкой к `rules/policy-lock.json`.

### Dual-KB 2.0 и управление базой знаний (`T-173`, `T-179`)
- Добавлен движок `Dual-KB 2.0` (`scripts/lib/KbIndex.psm1`) на базе встроенного `winsqlite3.dll` (FTS5, темпоральные срезы `AsOf`, 2-hop граф связей, `Mental Models` с `derivedFrom`, `accept` и межпроектная ACL-изоляция).
- Все **23** локальные записи в `knowledge/catalog.json` переведены из `draft` в статус `accepted` с content-bound полями `review`.

### Фабрика проектов, сдача, бэкапы, цепочка поставок и профили (`T-175`..`T-178`)
- Добавлена фабрика изолированных полиглот-репозиториев `df new` (`5` стековых профилей `ts-web`, `py-api`, `go-service`, `flutter-app`, `docker-infra`; тиры качества `C1/C2/C3`; уровни NDA; `mise.toml` и `.devcontainer`).
- Добавлены санитизированный экспорт клиентской сдачи `df handover`, верифицированное резервное копирование Control Plane `df backup run|verify`, оффлайн-аудит зависимостей `df deps audit` и локальный vault профилей `df profile`.

### Панель мониторинга, темп и Quality Gate (`T-167`, `T-180`, `T-181`, `T-182`)
- В `project-viewer` реализованы **18** цветовых схем WCAG 2.2 AA, RU/EN локализация по Правилу 15, модуль **Worklog & Velocity (`VEL-01`)**, а также двуязычные руководства `docs/studio-v3-guide.ru.md` и `docs/studio-v3-guide.en.md` по Правилу 16.
- Исправлен асинхронный pipe deadlock и диапазон одиночных push в `scripts/verify-push-size.ps1` (`T-180`).
- В `scripts/quality-gate.ps1` подключены все **29** регрессионных наборов (`Invoke-RegressionSuitePool` с `MaxParallel = 4`), охвачен синтаксический контроль модулей `.psm1` и добавлена защита от неподключённых тестов (`T-181`/`T-182`).

### Инфраструктурное укрепление V2 до 1.0.0-v3.6
- Защищены проверка `TempRoot`, очистка унаследованных переменных `GIT_*`, исключение scratch-каталогов `.work/` и `.manus/`, единый runtime-allowlist `config/runtime-support.json`, fail-closed `pre-push` scope guard с Unicode/CP866 проверкой и проверки метаданных KB CLI (`tasks/T-008-audit-remediation.md`).

## 2.0.0-development — 2026-11-14
- Создан чистый каркас V2 без переноса файлов и Git-истории прежнего эталона.
- Добавлены GitHub rules, read-only settings verifier, CI quality gate, pre-push hook и документация рабочего процесса.
- Спецификация продукта оставлена в статусе DRAFT до детализации и проверки критериев.
