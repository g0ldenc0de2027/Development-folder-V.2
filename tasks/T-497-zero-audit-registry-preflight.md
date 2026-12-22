# T-497 — Zero-Audit-Debt v2.1 (Pre-Flight + Phase 0): Unified audit-registry.json, Verifier & CODEOWNERS

Статус: done

## Зона файлов

- `.github/CODEOWNERS`
- `config/audit-registry.json`
- `scripts/quality-gate.ps1`
- `scripts/verify-audit-registry.ps1`
- `tasks/T-497-zero-audit-registry-preflight.md`
- `tests/df-audit-registry-checks.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- Зафиксированы эмпирические данные Pre-Flight (`Node v24.24.0`, `pnpm 11.20.0`, `PSScriptAnalyzer 1.25.0`, `--permission` + `node:sqlite`, `--use-system-ca`, `NODE_USE_ENV_PROXY`, том `I:` NTFS Fixed local 345 GB, GitHub ruleset `27253655`).
- Создан единый типизированный `config/audit-registry.json` (12 классов, 30 критичных дефектов, двойная независимая классификация Codex `gpt-6.3-astra` + Kimi `k3.2-flash` с согласием **26/30 = 86.7%**, строгий Tier 1 allowlist, `legacyKnownP0`, `publicToolsWhitelist`, `exceptionsRatchetCap: 0`).
- Добавлен `scripts/verify-audit-registry.ps1` и `tests/df-audit-registry-checks.ps1` (позитивный тест + 5 негативных фикстур + тест 7-дневного предупреждения `EXCEPTION_EXPIRING_SOON`).
- Расширен `.github/CODEOWNERS` защитным блоком на CI, конфиги, реестр, скрипты гейтов и модули авторизации.
