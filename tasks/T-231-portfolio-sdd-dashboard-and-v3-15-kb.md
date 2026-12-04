# T-231 — Portfolio SDD dashboard (/project-sdd) in Viewer, V3.15 KB record, and release 1.0.0-v3.16

Статус: done

## Зона файлов

- `tasks/T-231-portfolio-sdd-dashboard-and-v3-15-kb.md`
- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `knowledge/records/v315-intake-contract-and-gherkin-scaffold.md`
- `knowledge/catalog.json`
- `tests/project-viewer-regressions.ps1`
- `tests/project-viewer-ui-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`

## TaskPacket

- **req_id:** FR-231
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 80
- **max_retries:** 2
- **budget_usd:** 5.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- В `scripts/project-viewer.ps1` добавлен защищённый эндпоинт `GET /project-sdd?project=<id>` без утечек путей хоста, возвращающий `lifecycle`, `specConverge`, `intake`, `contract` и `oracle`.
- В `scripts/project-viewer.html` добавлена панель `#project-sdd-section` (чистый DOM, без `innerHTML`), а словарь Правила 15 расширен до `84` ключей по всем `10` локалям (`840` строк).
- Локальная БЗ пополнена принятой 26-й записью `v315-intake-contract-and-gherkin-scaffold` с проверкой `kb check = pass`.
- Релиз `1.0.0-v3.16` синхронизирован в CLI, MCP, документации, тестах и проходит `df doctor -Release -Json` (`12/12 PASS`).
