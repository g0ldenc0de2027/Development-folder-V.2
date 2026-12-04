# Development Folder V2 / Studio OS V3

**Назначение:** безопасный, воспроизводимый эталон и локальный Control Plane для создания и сопровождения изолированных проектов на современных языках и стеках.
**Версия продукта:** 1.0.0-v3.16
**Статус:** GitHub foundation и реализованное ядро Personal Software Studio OS V3 + Dual-KB 2.0 (`T-172`..`T-231`, 9 стековых профилей с SDD-профилями `Lite|Standard|Full` и полным каркасом GitHub/C4/Intake, `16` CLI-команд вкл. `df spec scaffold-tests` и `df gate -Intake|-Contract`, `30` MCP-инструментов, `12` модульных сценариев оркестрации `P1–P12` с контролями OWASP Agentic `ASI01–ASI10`, `SpecEngine` SDD/EARS/Gherkin и `3` человеческими гейтами `G4/Merge/G6`, Risk-Weighted + PERT/RCF прогнозом и метриками DORA-2025/2026+AI, криптографической подписью ECDSA P-256 для handover/backup, безопасным офлайн multi-format KB ingest, `df pr safeguards`, Clean-Room Handover + Auto UAT/Release Notes, `GET /studio` + `GET /studio-kb` + `GET /project-sdd` + `840` переведённых строк UI в просмотрщике, `26` принятых локальных и `9` общих записей БЗ) активны и переведены в `READY` (`spec/ТЗ.md` `1.0.0-ready-v3`); отложенные расширения `v2.0` (облачный HSM release signing, внешние OCR/ASR-воркеры и автономные runtime-адаптеры агентов) сохраняются `DRAFT / NOT READY` в [spec/СОСТОЯНИЕ.md](spec/СОСТОЯНИЕ.md). Создание worktree и координация задач описаны в [task workflow](tasks/README.md).

## Принципы

- Один создаваемый продукт — один репозиторий; эталон не превращается в монорепозиторий приложений.
- Новый функционал начинается с проверяемых требований и критериев приёмки.
- Языки и инструменты подключаются профилями проекта по необходимости (`df new`); все SDK не устанавливаются в эталон одновременно.
- Зависимости фиксируются lock-файлами, проверяются через `df deps audit` на поддержку, совместимость и карантин.
- Рабочая ветка и linked worktree изолированы для каждой задачи (`df task new`); в PR попадают только файлы из её зоны.
- Обычные изменения в `main` проходят через PR, зелёный CI и `scripts/github/check-squash-preflight.ps1` на точных SHA; подробности — в [docs/github-workflow.md](docs/github-workflow.md).

## Быстрый старт

Если проект размещён в административном Git-корне с linked worktrees, откройте зарегистрированное рабочее дерево. Для чтения актуальной `main` используйте `.worktrees/main`, для изменений — дерево своей задачи из `git worktree list`. На Windows рядом с административными копиями может быть указатель `00-ОТКРОЙТЕ-РАБОЧЕЕ-ДЕРЕВО.md`. Команды ниже запускайте в выбранном рабочем дереве.

Для разработки эталона требуется проверенная Windows 11 x64 GA 26H2 (build 26300) на ветке `ge_release`, указанная в allowlist `config/runtime-support.json`; PowerShell 7.6 LTS не ниже 7.6.10, Git и GitHub CLI. CI отдельно работает на `windows-2025` (Windows Server 2025 x64, build 26100). Windows 10, Windows 11 25H2 и другие неподтверждённые выпуски, ARM64, Windows Server как хост разработчика, Windows PowerShell 5.1, Linux и macOS не поддерживаются. Подробности и источники: [docs/development.md](docs/development.md).

Локальная диагностика, релизный контроль и полный gate:

    pwsh -NoProfile -File scripts/df.ps1 gate -Quick
    pwsh -NoProfile -File scripts/df.ps1 doctor -Deep
    pwsh -NoProfile -File scripts/df.ps1 doctor -Release
    pwsh -NoProfile -File scripts/df.ps1 mcp smoke -Json
    pwsh -NoProfile -File scripts/quality-gate.ps1

После клонирования настройте Git в зарегистрированном рабочем дереве до первого коммита и повторяйте настройку в каждом новом linked worktree командой `pwsh -NoProfile -File scripts/github/configure-local.ps1` (или создавайте ветки через `df task new`). Порядок веток, PR и проверок: [docs/github-workflow.md](docs/github-workflow.md). Цели и границы: [spec/ТЗ.md](spec/ТЗ.md) и [spec/СОСТОЯНИЕ.md](spec/СОСТОЯНИЕ.md).

## Правила, справка и знания

- Рабочие нормы: [rules/RULES.md](rules/RULES.md) (`rules/policy-lock.json`).
- Пользовательская справка Studio OS V3: [RU](docs/studio-v3-guide.ru.md) | [EN](docs/studio-v3-guide.en.md).
- База знаний Dual-KB 2.0: [knowledge/README.md](knowledge/README.md) и [docs/local-knowledge.md](docs/local-knowledge.md) (24 верифицированные локальные записи в `knowledge/catalog.json` и 7 канонических записей общей БЗ).
- История изменений: [CHANGELOG.md](CHANGELOG.md). Передача контекста: [docs/handoff.md](docs/handoff.md). Исходный аудит-реестр: [T-008](tasks/T-008-audit-remediation.md).
