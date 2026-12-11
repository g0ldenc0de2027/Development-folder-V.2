# Быстрый старт агента / Agent Quick Start

Компактная точка входа для нового ИИ-агента в `Development folder V.2`.

## 1. Обязательный порядок чтения

1. [README.md](../README.md) — обзор эталона, границы V2 и матрица ОС/рантайма (`Windows 11 x64 26H2`, `build 26300`, `ge_release`, `PowerShell 7.6.10+`).
2. [AGENTS.md](../AGENTS.md) — правила изоляции worktree, зоны файлов, атрибуции Git и формата отчёта.
3. [docs/handoff.md](handoff.md) — текущее состояние срезов, активные команды и ссылки на PR/Actions.
4. [rules/RULES.md](../rules/RULES.md) + релевантные записи обеих БЗ перед изменением кода:

```powershell
pwsh -NoProfile -File scripts/df.ps1 kb recall -Query "<тема задачи>" -IncludeShared
```

## 2. Безопасный цикл задачи (Linked Worktree)

Никогда не ведите разработку в bare admin root или напрямую в `main`:

```powershell
# 1. Проверить готовность среды (из чистого .worktrees/main)
pwsh -NoProfile -File scripts/df.ps1 task sync -Fetch -Strict
pwsh -NoProfile -File scripts/df.ps1 task audit

# 2. Создать изолированный worktree и карточку задачи
pwsh -NoProfile -File scripts/df.ps1 task new -TaskId T-NNN -Slug short-slug -Title "Описание задачи" -BaseRef origin/main

# 3. Заполнить ## Зона файлов в tasks/T-NNN-short-slug.md и проверить границы перед push
pwsh -NoProfile -File scripts/df.ps1 task scope -TaskId T-NNN -BaseRef origin/main
```

## 3. Верификация, PR и очистка

- **Быстрая проверка (~5 сек):** `pwsh -NoProfile -File scripts/df.ps1 gate -Quick -Json`
- **Полный релизный doctor:** `pwsh -NoProfile -File scripts/df.ps1 doctor -Release -Json`
- **Полный локальный gate перед push:** `pwsh -NoProfile -File scripts/quality-gate.ps1 -BaseRef origin/main`
- **Squash preflight перед merge:** `pwsh -NoProfile -File scripts/github/check-squash-preflight.ps1 ...`
- **Очистка влитых веток/worktree:** `pwsh -NoProfile -File scripts/df.ps1 task gc -IncludeMergedWorktrees`

## 4. Справочники по подсистемам

- **CLI Studio OS V3:** [docs/studio-v3-guide.ru.md](studio-v3-guide.ru.md) | [docs/studio-v3-guide.en.md](studio-v3-guide.en.md)
- **Dual-KB 2.0 (`kb.ps1` + `df kb`):** [docs/local-knowledge.md](local-knowledge.md)
- **GitHub & SQA Workflow:** [docs/github-workflow.md](github-workflow.md)
- **Project Viewer Dashboard:** [docs/project-viewer.md](project-viewer.md)
- **DF Control Center MCP App:** [control-center/README.md](../control-center/README.md)
- **ARBITER (`orchestrator/`):** для уже инициализированного локального SQLite-леджера используйте `pwsh -NoProfile -File scripts/df.ps1 orch status -Json`. Команды диагностики и восстановления описаны в [справочнике Studio V3](studio-v3-guide.ru.md#3-функции-и-команды-cli).
- **Локальный Desktop bridge (`desktop/`):** `npm --prefix desktop test` проверяет настольную оболочку и мост. Сведения о сборке и поставке находятся в [handoff](handoff.md).
