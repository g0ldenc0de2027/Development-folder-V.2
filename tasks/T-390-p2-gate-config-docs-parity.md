# T-390 — Enforce checks-script coverage in quality-gate, align runtime/template configs, and reconcile docs

Статус: in_progress

## Зона файлов

- `tasks/T-390-p2-gate-config-docs-parity.md`
- `scripts/quality-gate.ps1`
- `config/runtime-support.json`
- `desktop/package.json`
- `control-center/package.json`
- `config/template-feedback.json`
- `docs/roadmap.md`
- `spec/ТЗ.md`
- `spec/СОСТОЯНИЕ.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tests/quality-gate-regressions.ps1`
- `tests/df-template-feedback-regressions.ps1`

## Приёмка

- `scripts/quality-gate.ps1`: fail-closed проверка покрытия `*-checks.ps1` + запуск `orchestrator/test/*.test.mjs` и `desktop/test/*.test.mjs` при наличии `package.json` и `Node.js >= node.minimumVersion`.
- `config/runtime-support.json`, `desktop/package.json`, `control-center/package.json`: выровнен минимум `Node.js >= 22.13.0` (`verifiedOn` и правила OS/PowerShell сохранены).
- `config/template-feedback.json`: добавлены `orchestrator/` и `desktop/` в `managedPrefixes`.
- `docs/roadmap.md`, `spec/ТЗ.md`, `spec/СОСТОЯНИЕ.md`, `docs/studio-v3-guide.{ru,en}.md`: актуализированы числа (`18` команд CLI, `34` MCP-инструмента с учётом `orch_*`, `33` PowerShell-набора + Node-тесты, `Node.js >= 22.13.0`) с сохранением инвариантов `df-docs-and-gc-regressions.ps1`.
- Локально пройдены `quality-gate-regressions.ps1`, `df-docs-and-gc-regressions.ps1`, `df-template-feedback-regressions.ps1`, `verify-tracked-eol.ps1`.
