# T-578 — Adaptive CI Strategy Router, Hybrid Factory Templates & On-Demand Private Runner Manager

- **ID:** `T-578`
- **Статус:** `done`
- **Тип:** `feature / security / ci-factory`
- **Приоритет:** `P1`

## Цель
Внедрить в Development folder V.2 адаптивный CI-маршрутизатор (`cloud-public` / `cloud-lean` / `hybrid-private` / fail-closed), шаблоны гибридного CI в `FactoryCi.ps1` для новых приватных проектов и on-demand Self-Hosted Runner Manager в `DF Control Center` с жёстким `isPrivate === true` guard и авто-определением тарифа GitHub.

## Зона файлов
- `config/pure-l1a-manifest.json`
- `control-center/capabilities.json`
- `control-center/package.json`
- `control-center/src/core/self-hosted-runner-policy.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/delivery-views.mjs`
- `control-center/test/t578-hybrid-ci-runner-manager.test.mjs`
- `scripts/lib/FactoryCi.ps1`
- `scripts/project-ci.ps1`
- `tasks/INDEX.md`
- `tasks/T-578-hybrid-ci-factory-and-private-runner-manager.md`
- `tests/df-factory-ci-checks.ps1`

## Что сделано
- **Pure L1a политика (`control-center/src/core/self-hosted-runner-policy.mjs`)**:
  - `validateRunnerRepoSlug`, `validateRunnerLabel`, `validateIsolatedRunnerDir` (запрет relative, UNC, root, traversal, `.git`).
  - `evaluateSelfHostedRunnerSafety`: hard fail-closed (`PUBLIC_REPO_SELF_HOSTED_FORBIDDEN`, `REPO_VISIBILITY_UNVERIFIED`).
  - `resolveCiStrategy`: авто-выбор `cloud-public` (Public), `hybrid-private` (Private + Free / billingBlocked / storageBlocked), `cloud-lean` (Private + Pro/Team с нормальной квотой или fail-closed при неизвестной видимости).
  - `formatRunnerInventory`: нормализация инвентаря раннеров без глобальных часов.
- **Control Center (`pr-release-gate.mjs`, `tool-auth-policy.mjs`, `capabilities.json`, UI)**:
  - Инструмент `app_self_hosted_runner_action` (`status`/`preflight` -> `authenticated-read`, `drain` -> `confirmed-write`).
  - Проверка владельца репозитория (`user` vs `orgs/<owner>`) для корректного `githubPlan`, защита от запуска произвольного `runnerDir` (только фиксированный доверенный лаунчер, `DF_RUNNER_DIR` как данные), сброс чужого кешированного инвентаря после `drain`.
  - Компактная UI-панель в `PR & Release Gate` (`ds:audit 10/10`, ноль inline `style=`, иконки `dfIcon`).
- **Project Factory (`scripts/lib/FactoryCi.ps1`, `scripts/project-ci.ps1`)**:
  - Обратно-совместимые режимы `cloud` (default), `cloud-lean` и `hybrid-private` с пропуском Draft PR, `GITHUB_STEP_SUMMARY` (`0 MB`, `shell: pwsh`), очисткой `GIT_*` в `local-ci.sh` и `.githooks/pre-push`, проверкой pushed SHA, проверкой `repository.private == true` и non-fork в `ci.yml`, проверкой `.runner` `gitHubUrl` и честным timeout в `runner-on-demand.ps1`.
  - Безопасная миграция между доверенными `runnerMode`/`runnerLabel` и расширение журнала отката до 5 файлов.

## Проверки и Codex CLI Cross-Review
- `codex exec` (`gpt-6.3-astra`, RO): 10/10 замечаний (2 P0 + 4 P1 + 4 P2) закрыты полностью.
- `ds:check`, `ds:audit`, `build`, `t578`, `T-547`, `df-factory-regressions.ps1` и полный `pre-push` `quality-gate`: PASS.
