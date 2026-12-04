# T-227 — Документация Rule 16, синхронизация спецификаций и релиз `1.0.0-v3.14`

Статус: done

## Зона файлов

- `tasks/T-227-docs-and-release-v3-14.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `tests/df-cli-regressions.ps1`
- `CHANGELOG.md`
- `README.md`
- `docs/handoff.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`

## TaskPacket

- **req_id:** FR-227
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 60
- **max_retries:** 2
- **budget_usd:** 4.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- Версия продукта синхронизирована на `1.0.0-v3.14` в `scripts/df.ps1`, `scripts/lib/DfMcp.psm1`, `tests/df-cli-regressions.ps1`, `CHANGELOG.md`, `README.md`, `docs/handoff.md` и `spec/СОСТОЯНИЕ.md`.
- Оба двуязычных руководства Правила 16 (`docs/studio-v3-guide.ru.md`, `docs/studio-v3-guide.en.md`) обновлены с сохранением разделов `## 1.`..`## 7.`, документируют все `15` команд CLI, все `27` инструментов `df-mcp`, `P1–P12`, OWASP `ASI01–ASI10`, `SpecEngine`, `RiskProfile`, `DORA-2025/2026+AI`, `78 × 10 = 780` строк UI, auto UAT / release notes / clean-room handover / `RETIRED` и не содержат путей хоста или email.
- `df doctor -Release -Json` проходит 12/12 проверок с паритетом `1.0.0-v3.14`.
