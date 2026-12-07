# T-288 — Синтез отчёта GitHub Copilot (2026-11-18), глубокий аудит 14 GitHub-конкурентов и усиление бэклога ARBITER v2

Статус: done

## Цель

Провести сквозной аудит отчёта `2026-11-18_GitHub-Copilot_Мультиагентный-оркестратор-разработки.md` и живую проверку исходников/лицензий всех 14 упомянутых GitHub-репозиториев через `gh api`, отобрать неизбыточные защитные и архитектурные механизмы (clean-room, без копирования стороннего кода) и зафиксировать их в мастер-архитектуре `ARBITER v2`, дорожной карте и плановых карточках `T-276..T-283`.

## Ключевые результаты

- В [`docs/orchestrator-v2-blueprint.md`](../docs/orchestrator-v2-blueprint.md) добавлены 10 проверенных OSS-доноров (итого `42` OSS-донора + 4 проверенных red-line/архивных репозитория), уточнены красные линии лицензий по дословным текстам (`langgenius/dify` Modified Apache-2.0, `n8n-io/n8n` SUL 1.0 + `.ee.`, `microsoft/autogen` `archived: true`, `BerriAI/litellm` `NOASSERTION`).
- Расширен `§2.2` разбором исходников `OpenHands/software-agent-sdk` (`F05-run-pause-interrupt.md`, `F08-confirmation-security-secrets.md`), `microsoft/agent-framework` (`check_pr_workflow_changes.js` anti-TOCTOU), `BerriAI/litellm` (`cost-map-guard.yml`, `no-claude-directory.yml`) и урока безопасности `GitLab Duo setup_script`.
- Введены механизмы `№ 28–31` (итого `31` механизм) и обновлена матрица трассировки + карточки [`T-276`](T-276-arbiter-permits-outbox-and-budget-tx.md), [`T-277`](T-277-windows-runtime-job-objects-and-pull-only-git.md), [`T-278`](T-278-acp-a2a-api-adapters-and-credential-broker.md), [`T-280`](T-280-sealed-test-vault-cross-review-and-bisecting-merge-train.md), [`T-281`](T-281-quota-guard-waste-monitor-watchdog-and-otel.md), [`T-283`](T-283-hard-isolation-b2-client-contour-and-orch-conformance.md), [`docs/roadmap.md`](../docs/roadmap.md) и [`CHANGELOG.md`](../CHANGELOG.md).

## Зона файлов

- `docs/orchestrator-v2-blueprint.md`
- `docs/roadmap.md`
- `CHANGELOG.md`
- `tasks/INDEX.md`
- `tasks/T-276-arbiter-permits-outbox-and-budget-tx.md`
- `tasks/T-277-windows-runtime-job-objects-and-pull-only-git.md`
- `tasks/T-278-acp-a2a-api-adapters-and-credential-broker.md`
- `tasks/T-280-sealed-test-vault-cross-review-and-bisecting-merge-train.md`
- `tasks/T-281-quota-guard-waste-monitor-watchdog-and-otel.md`
- `tasks/T-283-hard-isolation-b2-client-contour-and-orch-conformance.md`
- `tasks/T-288-copilot-report-and-14-github-donors-audit.md`

## Приёмка

- Все 14 GitHub-проектов из отчёта Copilot проверены по фактическим лицензиям, архивному статусу и реальным исходникам/CI-скриптам; запрещённые лицензии (`dify`, `n8n`, `litellm`, `autogen`) зафиксированы в красных линиях без копирования кода.
- В [`docs/orchestrator-v2-blueprint.md`](../docs/orchestrator-v2-blueprint.md) отражены механизмы `№ 28–31`, таблица доноров (`42` строки) и обновлённая матрица трассировки для `T-276..T-283`.
- Перегенерён [`tasks/INDEX.md`](INDEX.md), пройдены `scripts/verify-task-scope.ps1`, `df task audit`, `quality-gate` CI и локальный pre-push с `chcp 65001`.
