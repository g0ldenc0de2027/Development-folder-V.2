# T-500 — Zero-Audit-Debt v2.1 (Wave 4): merge_group Trigger, G-01 Allowlist Guard & Node --permission Canary

Статус: done

## Зона файлов

- `.github/workflows/quality-gate.yml`
- `scripts/quality-gate.ps1`
- `scripts/verify-layer-boundaries.mjs`
- `tasks/T-500-merge-group-ast-boundary-guard.md`
- `tests/df-layer-boundary-checks.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- В `.github/workflows/quality-gate.yml` добавлен триггер `merge_group:` для ветки `main` с сохранением `permissions: contents: read`, SHA-пиннинга и без `pull_request_target`.
- Добавлен `scripts/verify-layer-boundaries.mjs` (G-01 allowlist: разрешён только `node:crypto` + `import type`, блокируются `node:*`, `process.getBuiltinModule`, `createRequire`, `new Function`, глобал `process`, `Date.now()`, `Math.random()`, импорты IO/L1b).
- Реализован `--canary-permission` на Node `--permission`, доказывающий блокировку записи даже через `process.getBuiltinModule('node:fs')` (`ERR_ACCESS_DENIED`).
- Добавлен `tests/df-layer-boundary-checks.ps1` (автоподхватывается `quality-gate.ps1`).
