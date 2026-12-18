# T-415 — Port Security & Reliability Hardening from PRs #287, #288, and #293 Gate Scripts

Статус: merged

## Зона файлов

- `tasks/T-415-security-reliability-audit-kb-npm-gates.md`
- `tasks/INDEX.md`
- `orchestrator/src/telemetry/audit-tail.mjs`
- `orchestrator/test/audit-tail-recovery.test.mjs`
- `docs/local-knowledge.md`
- `scripts/kb.ps1`
- `scripts/lib/KbIndex.psm1`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/TaskCard.psm1`
- `scripts/verify-npm-lockfiles.ps1`
- `scripts/verify-npm-quarantine.ps1`
- `scripts/quality-gate.ps1`
- `tests/kb-regressions.ps1`
- `tests/kb2-regressions.ps1`
- `tests/df-cli-regressions.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/ide-cache-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- Перенесён механизм координации и аварийного восстановления `AuditTailLedger` (`audit-tail.mjs` с SQLite-блокировкой и журналом `.pending.json`) из `#287` (`T-305`); подтверждено `orchestrator` `npm test` (`65/65` PASS, включая `audit-tail-recovery.test.mjs`).
- Перенесена маркировка недоверенных записей БЗ (`recordTrust: untrusted`), детекция инструкционных шаблонов `flagged` в `Search-KbIndex` / `Search-KbFederated` и диагностика `federatedScopeCheck` / `federatedInvalidScopeCount` в `kb.ps1 doctor` из `#288` (`T-309`) поверх актуального `main` с сохранением статуса свежести `unverified`.
- Перенесены и интегрированы в `quality-gate.ps1`, `df.ps1` и `DfMcp.psm1` три скрипта-гейта из `#293` (`T-306`): `scripts/lib/TaskCard.psm1`, `scripts/verify-npm-lockfiles.ps1` (для `desktop`, `orchestrator`, `control-center`) и `scripts/verify-npm-quarantine.ps1` (совместимый как с локальным npm 12+, так и с CI-раннером `npm 10.9.9`), с соответствующими регрессионными тестами; `quality-gate.ps1` и `verify-task-scope.ps1` проходят со статусом PASS.
