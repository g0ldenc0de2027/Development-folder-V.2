# T-280 — Sealed Test Vault (Red-First), Cross-Vendor Review, Reactions и Bisecting Merge Train

Статус: done

## Цель

Устранить самопроверку, подгонку тестов («Green Means Lie») и конфликты при параллельной интеграции веток за счёт изолированного тестового оракула, двухуровневого кросс-ревью, детерминированных реакций без расхода LLM-токенов и бисектирующего `Merge Train`.

## Ключевые механизмы и доноры

- **Sealed Test Vault, `Red-First Check` & Mutation Testing (`Enderfga/claw-orchestrator`, `WorkBuddy ORCHESTRA v3.0`, `ZCode GLM-5.3`):** эталонные приёмочные тесты хранятся вне `read_set`/`write_set` воркера; верификатор сам собирает `base_sha + diff(write_set)`, проверяет **Red-First** (новый тест на баг падает на `base_sha` и проходит на `head_sha`), прогоняет AST-запрет слабых проверок (`assert True`, `.skip`) и diff-scoped мутационное тестирование (`>= 1` убитый мутант). Возвращаются 5-значные статусы (`PASS | FAIL | SKIP | NOT_COVERED | NOT_APPLICABLE`, где `SKIP != PASS`).
- **Two-Level Cross-Vendor Independent Review (`Kiro`, `MiMo v2`, `Manus R3`):** вычисление 5-осевого `independence_score` (`0.30*ProviderFamily + 0.20*Principal + 0.15*Binary + 0.25*ContextIsolation + 0.10*Lineage`; порог `>= 0.65` стандарт и `>= 0.85` C3/код от `Lead`). Обезличивание контекста (ревьюер не видит переписку автора). Калибровка на наборе со скрытыми дефектами + **Rubber-Stamp Detector** при approval rate `> 95%`.
- **Targeted Return Protocol (`Codex Pilot v1.0`) & Noise Filter:** замечания ревью без `requirement_id + file + line + evidence` отбрасываются; возврат на доработку передаёт пройденные AC, проваленные `claim_id` и требование дельта-маркера.
- **Deterministic `Reactions` & Bisecting `Merge Train` (`OrchestratorInc/agent-orchestrator`, `gastownhall/gastown` Refinery, `Manus R3` H/B/M/S):** падения CI и комментарии ревью маршрутизируются к владельцу ветки без траты токенов LLM; `Merge Train` сверяет четвёрку SHA `H/B/M/S`, при сбое стека выполняет бисекцию для выделения единственного виновного PR и выпускает `One-Shot Permit` для слияния владельцем.
- **Staging-канал тестов `tests/proposed/T-NNN/`, `L2 Syft/Trivy`, `L3 Playwright-MCP` и Outbox багов (`Gemini-4-Hydrogen §7`, `The-PR-Agent/pr-agent`, `anchore/syft`, `aquasecurity/trivy`, `microsoft/playwright-mcp`):** предлагаемые исполнителем тесты проходят AST-сканер и `Red-First Check` перед приёмом в `Sealed Test Vault`; уровень `L2` генерирует SBOM через `Syft` + аудит `Trivy`; `L3` проверяет UI/WCAG 2.2 AA и локали через `Playwright-MCP + axe-core`; статус бага `VERIFIED_CLOSED` выставляется только верификатором по `merge_result_sha` с фиксацией в `refs/arbiter/state/ledger/bugs/<UUID>.json`.
- **Pre-Run Raw-Byte хеширование конфигов проверок (`Enderfga/claw-orchestrator::src/verify/protected-tests.ts`, `arXiv:2510.20270`):** до начала работы воркера фиксируются сырые байтовые SHA-256 с диска (в обход Git clean-фильтров и CRLF) не только тест-файлов и конфигов раннеров (`vitest/jest/playwright/pytest/phpunit`), но и конфигов линта/форматирования/типизации (`tsconfig*.json`, `eslint.config.*`, `.eslintrc*`, `.prettierrc*`); слепые зоны (inline Rust `#[cfg(test)]`, общий `pyproject.toml`, `.gitignore`-пути) явно маркируются `NOT_COVERED`.
- **Anti-TOCTOU инспекция PR и доверенный `cost-map-guard` (`microsoft/agent-framework::check_pr_workflow_changes.js`, `BerriAI/litellm::cost-map-guard.yml`):** двойной fetch ревизий PR (`head.sha`/`base.sha` до и после обхода файлов), проверка потолка GitHub API (`changed_files <= 3000` -> fail-closed эскалация), проверка **и `filename`, и `previous_filename`** (переименования в `.github/workflows/`), `assertPRRevisionMatches` прямо перед мутацией и проверка диффов `pricing-catalog.json` на чекауте доверенного `base.sha` (`persist-credentials: false`).

## Зона файлов

- `orchestrator/src/verify/sealed-vault.mjs`
- `orchestrator/src/verify/red-first-and-mutation.mjs`
- `orchestrator/src/review/cross-review-engine.mjs`
- `orchestrator/src/review/targeted-return.mjs`
- `orchestrator/src/merge-train/refinery.mjs`
- `orchestrator/src/merge-train/reactions.mjs`
- `orchestrator/test/review-oracle-and-merge-train.test.mjs`
- `tasks/T-280-sealed-test-vault-cross-review-and-bisecting-merge-train.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- Код от `Lead` или воркера физически не может перейти в `TRAIN_QUEUED` с `self_review = true`, с тем же `vendor_family` для `C2/C3` или без прохождения `independence_score`.
- Оракул стабильно отклоняет тест с закомментированным `assert`, тест, проходящий уже на `base_sha` (нарушение Red-First), и попытку протащить `SKIP` как `PASS`.
- Искусственный конфликт в 1 из 4 параллельных веток в `Merge Train` локализуется бисекцией ровно на дефектный PR без отката остальных 3 зелёных веток.
