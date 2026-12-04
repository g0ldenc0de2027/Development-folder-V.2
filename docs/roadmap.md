# План Development Folder V2

## Этап 0 — чистый GitHub foundation
- [x] Создать новый репозиторий без переноса истории и файлов V1.
- [x] Активировать ruleset main и read-only Actions permissions.
- [x] Включить GitHub secret scanning/push protection и Dependabot alerts/updates; dependency graph прямо проверяется через SBOM endpoint (SPDX-2.3), а не inferred из Dependabot.
- [x] Первый hosted CI прошёл; exact `quality-gate` от GitHub Actions App `15368` установлен как strict required status check и подтверждён live verifier.
- [x] Проверен полный initial diff; root commit `0641901e825fdede9e1fdabf3fa83078ce5ab8ad` опубликован в подтверждённо пустой remote.

## Этап 1 — specification readiness
- [ ] Согласовать scope, матрицу ОС, стековые профили, локальную базу знаний, прогресс/ETA.
- [ ] Исследовать ecosystem profiles по актуальным официальным источникам.
- [ ] Обновить ТЗ, критерии приемки и readiness до READY.

## Этап 2 — надежное task lifecycle
- [x] Автоматизация создания worktrees и базового task lifecycle реализована в `scripts/df.ps1` (`df task new|list|scope|audit|gc`; `T-172`, `T-177`, `T-203`). FR-002/AC-007 сохраняют требования к полному циклу задачи.
- [x] Локальная проверка worktree и файловой зоны по карточке задачи действует в pre-push после [PR #8](https://github.com/g0ldenc0de2027/Development-folder-V.2/pull/8).
- [ ] Сверять base SHA и live origin/main до commit/publish.
- [ ] Проверить реальные границы защиты GitHub Free.

- [x] T-003 merged: PR #3, squash commit 9f98b28046ca605577e5a829e02818335f66174c; independent Antigravity review approved exact head. Historical pre-merge snapshot follows: T-003 remains open draft PR #3. Code-fix verification tuple: head 5c3eaf06dd5ee9a518659db015e4ffbc54b8a982, base c98a1922dee2dedeaed6eeb528d72098beb3a128, hosted run 43622066954 SUCCESS, event/test merge-result 5fb052c8094ceb3f530b306d8ba164416411d63f with exact parents. Copilot findings from bbd8abc (P2 copular false negative, P3 stale CI wording) were fixed in 5c3eaf0. Local quality gate and push preflight passed. GitHub Actions validates every later PR revision separately; fresh independent review on the latest PR head remains required and no GitHub-native review is present.
- [ ] Implement remaining no-App merge safeguards: owner remains the trust root; manual review and gate-change residual risk are documented in docs/github-workflow.md; evaluate any additional local-only controls separately.
- [ ] Verify both account email safeguards before the next GitHub-generated merge.
- [x] Реализована fail-closed политика размера push и запрещённых бинарников (`scripts/verify-push-size.ps1` в `.githooks/pre-push` и PR CI; `T-178`, `T-203`; историческая исходная заметка на момент T-003: "No per-file blob or aggregate push-size gate exists yet"). Пороги проекта (10 MiB на файл, 40 MiB суммарно на diff) заданы ниже лимитов GitHub: [push protection skips public-repository pushes above 50 MB](https://docs.github.com/en/code-security/reference/secret-security/secret-scanning-scope), [single Git objects above 100 MB are blocked](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits), and [a push is capped at 2 GiB](https://docs.github.com/en/get-started/using-git/troubleshooting-the-2-gb-push-limit).
## Этап 3 — reusable project profiles
- [x] Сервер/web/API, сайты и dashboards (`ts-web`, `py-api`, `go-service`, `dotnet-api`, `rust-service`).
- [x] Mobile и desktop (`flutter-app`).
- [ ] Data engineering, analytics, ML/AI.
- [ ] Databases, queues, cache, search.
- [x] CLI, libraries, integrations, infrastructure (`docker-infra`, `df new`, `mise.toml`, `.devcontainer`).
- [x] Для каждого из 7 профилей определены поддерживаемые версии, lockfiles, tests, security, офлайн CycloneDX 1.5 SBOM (`df deps audit` / `df deps sbom`) и CI; deployment-адаптеры под внешние облака и расширенный Data/ML каталог вынесены за базовый контур.

## Этап 4 — прогресс и база знаний
- [ ] Измеримый denominator требований и приемки (закрыт для панели V2 и `project-viewer`, общепродуктовая спецификация `v0.5.0` остаётся в доработке).
- [x] Фактическая скорость, прогноз сроков и неопределенность (модуль Worklog & Velocity `VEL-01`, сценарный календарный прогноз и история решений).
- [x] Безопасное подключение общей базы знаний с provenance, ACL и явным отказом при недоступности (`df kb recall -IncludeShared`, MCP `kb_recall`, `df kb promote`, fail-closed `KB_SHARED_UNAVAILABLE`; `T-209`).
- [x] Dashboard состояния эталона и создаваемых проектов (`project-viewer`, 18 тем WCAG 2.2 AA, 10 локалей, `df viewer sync`).

## Этап 5 — Personal Software Studio V3 (реализовано в T-172..T-211)
- [x] Единый CLI `scripts/df.ps1` (15 команд), автоматический task lifecycle (`df task new|list|scope|audit|gc`, включая `-IncludeMergedWorktrees`) и push-size / banned-artifact gate (`scripts/verify-push-size.ps1` в pre-push и PR CI).
- [x] Dual-KB 2.0 (`KbIndex.psm1` на `winsqlite3.dll`: FTS5, `AsOf`, граф, `Mental Models` с `derivedFrom`, `accept` с сохранением Schema 1, федеративный поиск `-IncludeShared`, `df kb promote` и ACL-изоляция) и принятый в канон локальный корпус (`23` записи `accepted` в `knowledge/catalog.json`) + модернизированная общая БЗ.
- [x] Локальный stdio Control Plane `df-mcp` (`16` инструментов + hardening `T-199` + `includeShared`), синхронизация AI-адаптеров (`df agents sync`), фабрика проектов (`df new` на `7` стеков), клиентская сдача (`df handover`), бэкапы (`df backup run|verify`), аудит зависимостей и CycloneDX 1.5 SBOM (`df deps audit|sbom`) и vault клиентских профилей (`df profile`).
- [x] Монитор проекта (`18` тем WCAG 2.2 AA вкл. `.heat-3`/`.heat-4` `--vel-heat-ink`, все 10 локалей Rule 15 с RTL `<bdi>` и `38` ключами i18n, Worklog & Velocity, `FixedTimeEquals` token check) и полный параллельный `quality-gate.ps1` (`28` регрессионных наборов + проверка всех модулей `.psm1`).
- [ ] Отложенные расширения `v2.0`: внешние OCR/ASR-воркеры и облачный release signing.
