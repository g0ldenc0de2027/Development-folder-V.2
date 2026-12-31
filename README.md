# Development Folder V2 / Studio OS V3

**Назначение:** безопасный, воспроизводимый эталон и локальный Control Plane для создания и сопровождения изолированных проектов на современных языках и стеках.
**Версия продукта:** 1.0.0-v3.27
**Статус:** GitHub foundation и реализованное ядро Personal Software Studio OS V3 + Dual-KB 2.0 + безопасный оркестрационный Слой A (`T-172`..`T-292`, 9 стековых профилей с SDD-профилями `Lite|Standard|Full`, стартовым планом сроков/бюджета `plan/project-plan.json` и опциональным клиентским контуром `-ClientContour`, `22` CLI-команды вкл. `df spec context-pack`, `df task index`, `df backup restore`, `df orch ...`, `df design`, `df desk`/`ask`/`approve` и `df template clone|stamp|diff|capture|push|export|inbox|check-updates|upgrade|rollback`, `41` hash-pinned MCP-инструмента (`30` базовых + `4` `orch_*` + `7` `design_*`) в [config/capability-map.json](config/capability-map.json), `12` спецификационных процессов оркестрации `P1–P12` [specification workflows] с контролями `CTRL-01..08` / OWASP `ASI01–ASI10`, контракты `contracts/orch.*.v1.schema.json`, Test-Oracle AST/weak-check + Anti-Thrash + Red-First, SARIF 2.1.0 L2, ADR-02 S2-AUTO breaker, `G7 != G9 != G10` + Zero Claims Guard + clean-room Git SHA handover с пиннингом ключа, OAR/corridor аналитика и `870` переведённых строк UI в просмотрщике, единая панель `DF Control Center` с двухуровневой навигацией, паспортом сроков/цены, графиками Дни/Недели/Месяцы и авто-обнаружением `Projects/*`, локальный SQLite WAL-реестр `ARBITER` и `Windows Desktop` bridge при отключённом по умолчанию unattended paid dispatch, Dual-KB Schema-2 коллекционная федерация (`40` локальных / `59` общих канонических записей, `workspace-roots.json`, `Shared KB Gate`, `DF_REQUIRE_SHARED_KB=1`), опциональный Trivy offline CVE-скан (`-ScanVulnerabilities`) и `38` параллельных CI-сьютов) активны и переведены в `READY` (`spec/ТЗ.md` `1.0.0-ready-v3`); отложенные расширения `v2.0` (unattended paid `Studio Dispatch`, облачный HSM release signing и внешние OCR/ASR-воркеры) сохраняются `DRAFT / NOT READY` в [spec/СОСТОЯНИЕ.md](spec/СОСТОЯНИЕ.md). Создание worktree, индекс [tasks/INDEX.md](tasks/INDEX.md) и координация задач описаны в [task workflow](tasks/README.md).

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

### Сквозной Quickstart Lite (требования -> API -> тест -> ZIP -> UAT)

Быстрый сквозной цикл создания, проверки и clean-room передачи нового сервиса на профиле `Lite` (`C1`):

1. Инициализируйте проект и проверьте стартовые гейты (`Spec`, `Intake`, `Contract`, `Oracle` и стартовый тест):

    pwsh -NoProfile -File scripts/df.ps1 new -Name my-lite-api -Destination <dir> -Profiles go-service,ts-web -Tier C1 -RiskProfile Lite
    pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot <dir>/my-lite-api -Spec -RiskProfile Lite
    pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot <dir>/my-lite-api -Intake -RiskProfile Lite
    pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot <dir>/my-lite-api -Contract -Strict
    pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot <dir>/my-lite-api -Oracle -Strict

2. Добавьте `spec/acceptance/fr-001.feature` с тегами `@FR-001` / `@NFR-001` и `@negative`, сгенерируйте каркас, замените заглушки реальными тестами и зафиксируйте ревизию доказательств (`ev_sha`) двумя последовательными коммитами:

    # (a) Создать spec/acceptance/fr-001.feature (@FR-001 @NFR-001 и @negative), затем сгенерировать каркас:
    pwsh -NoProfile -File scripts/df.ps1 spec scaffold-tests -ProjectRoot <dir>/my-lite-api -Stack go-service
    # (b) Заменить TODO-сценарии на реальную проверку (200/404 и latency), выполнить `go test ./...` и strict Oracle, затем коммит #1 (код/тесты):
    pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot <dir>/my-lite-api -Oracle -Strict
    git -C <dir>/my-lite-api add spec/acceptance tests cmd && git -C <dir>/my-lite-api commit -m "test: verified acceptance"
    # (c) Создать plan/traceability.csv с каноническим 9-колоночным заголовком и двумя строками доказательств (`ev_sha` первого коммита), затем коммит #2:
    # req_id,adr_id,task_id,ac_id,test_id,ev_id,ev_sha,ev_status,status
    # FR-001,ADR-0001,T-001,AC-001,cmd/server/main_test.go,EV-001,<HEAD_SHA>,PASS,done
    # NFR-001,ADR-0001,T-001,AC-002,tests/acceptance/fr_001_acceptance_test.go,EV-002,<HEAD_SHA>,PASS,done
    git -C <dir>/my-lite-api add plan/traceability.csv && git -C <dir>/my-lite-api commit -m "chore: bind traceability evidence"

3. Подтвердите `SpecConverge` и соберите/проверьте clean-room ZIP-пакет:

    pwsh -NoProfile -File scripts/df.ps1 gate -ProjectRoot <dir>/my-lite-api -SpecConverge -Strict
    pwsh -NoProfile -File scripts/df.ps1 handover -ProjectRoot <dir>/my-lite-api -OutDir <out> -DeliveryMode CodeTransfer -IncludeUat -CleanRoomVerify
    pwsh -NoProfile -File scripts/df.ps1 handover -VerifyArchive <out>/my-lite-api-handover.zip -DeliveryMode CodeTransfer -RequireSbom -RequireUat -Json

После клонирования настройте Git в зарегистрированном рабочем дереве до первого коммита и повторяйте настройку в каждом новом linked worktree командой `pwsh -NoProfile -File scripts/github/configure-local.ps1` (или создавайте ветки через `df task new`). Порядок веток, PR и проверок: [docs/github-workflow.md](docs/github-workflow.md). Цели и границы: [spec/ТЗ.md](spec/ТЗ.md) и [spec/СОСТОЯНИЕ.md](spec/СОСТОЯНИЕ.md).

## Правила, справка и знания

- Рабочие нормы: [rules/RULES.md](rules/RULES.md) (`RULES 0.6.0`, `rules/policy-lock.json`).
- Пользовательская справка Studio OS V3: [RU](docs/studio-v3-guide.ru.md) | [EN](docs/studio-v3-guide.en.md).
- База знаний Dual-KB 2.0: [knowledge/README.md](knowledge/README.md) и [docs/local-knowledge.md](docs/local-knowledge.md). [Снимок T-313 от 2026-12-10](tasks/archive/rollup-T-001-T-589.md): 27 принятых локальных записей в `knowledge/catalog.json` и 17 канонических записей общей БЗ (число 17 — не текущий размер общего каталога). Актуальный локальный срез по `config/capability-map.json`: **40** принятых локальных записей (обновлено с 32 в `T-512`). Локальный индекс `.index/` перестраивается через `df kb index`.
- История изменений: [CHANGELOG.md](CHANGELOG.md). Передача контекста: [docs/handoff.md](docs/handoff.md). Исходный аудит-реестр: [историческая карточка T-008](https://github.com/g0ldenc0de2027/Development-folder-V.2/blob/e9c5e5881a3e95777c6a608d17e5ff3ad826cf8f/tasks/T-008-audit-remediation.md); сводная запись — [rollup](tasks/archive/rollup-T-001-T-589.md).
