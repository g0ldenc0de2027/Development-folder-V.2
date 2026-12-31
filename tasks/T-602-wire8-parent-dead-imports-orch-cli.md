# T-602 — Expand Wire 8 Dead-Import Scan to `../` & Eliminate 28 `typeof === 'function'` Checks

- **Статус**: in_progress
- **Ветка**: `task/T-602-wire8-parent-dead-imports-orch-cli`
- **Цель**: Расширить проверку dead-import в `scripts/verify-no-shelfware.mjs` (Wire 8) на относительные родительские пути `../`, заменить все 28 предсуществующих `typeof ... === 'function'` проверок готовности в `orchestrator/src/runtime/cli-subcommands.mjs` и `orchestrator/src/runtime/cli-subcommands-extra.mjs` на безопасные zero-side-effect вызовы / fail-closed пробы без сетевого и дискового I/O, и закрепить регрессионными тестами.

## Зона файлов

- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/src/runtime/cli-subcommands.mjs`
- `orchestrator/test/cli-wave2-subcommands.test.mjs`
- `orchestrator/test/cli-wave3-subcommands.test.mjs`
- `scripts/verify-no-shelfware.mjs`
- `tasks/T-602-wire8-parent-dead-imports-orch-cli.md`
- `tests/t599-anti-theatre-checks.ps1`

## Проверка

- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json`
- `pwsh -NoLogo -NoProfile -File tests/t599-anti-theatre-checks.ps1`
- `npm --prefix orchestrator test`
- `node --test --test-timeout=60000 control-center/test/no-shelfware-audit.test.mjs control-center/test/architecture-guards.test.mjs`
- `git diff --check` and `git ls-files --eol`
