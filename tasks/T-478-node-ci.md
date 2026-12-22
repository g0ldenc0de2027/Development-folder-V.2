# T-478 — Pin CI Node and verify SQLite and Local CI coverage

Статус: in_progress

## Зона файлов

- `scripts/github/select-ci-node.ps1`

- `.node-version`
- `.github/workflows/quality-gate.yml`
- `scripts/verify-ci-node.mjs`
- `scripts/local-ci/runtime.test.mjs`
- `tests/df-factory-regressions.ps1`
- `docs/local-ci.md`
- `tasks/T-478-node-ci.md`

## Приёмка

- WB-02. Оба задания workflow выбирают Node из .node-version и сверяют фактическую версию. Проверить запись, чтение и откат SQLite на целевой и минимальной версиях.
- LCI-09. Включить controller.test.mjs и проверку inline JS обеих страниц. Проверить отказ при неверном профиле.
- Команды `node --test scripts/local-ci/*.test.mjs`, `pwsh -NoProfile -File tests/df-factory-regressions.ps1`, `pwsh -NoProfile -File tests/quality-gate-regressions.ps1`.
- Kimi K3.2 Flash предложил тест транзакции SQLite. Реализация дополнена проверкой политики и освобождением ресурса.
