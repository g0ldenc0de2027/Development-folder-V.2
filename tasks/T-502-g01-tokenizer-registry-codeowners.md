# T-502 — P0 G-01 Tokenizer Fix, 8/8 Pure L1a Coverage, CODEOWNERS & Audit Registry Drift Guard

Статус: done

## Зона файлов

- `.github/CODEOWNERS`
- `config/audit-registry.json`
- `scripts/verify-audit-registry.ps1`
- `scripts/verify-layer-boundaries.mjs`
- `tasks/T-502-g01-tokenizer-registry-codeowners.md`
- `tests/df-audit-registry-checks.ps1`
- `tests/df-layer-boundary-checks.ps1`

## Приёмка

- Закрыты `M-P0-01` (`QDR-01`, `QDR-02b`): `stripCommentsLexical()` в `scripts/verify-layer-boundaries.mjs` заменяет наивный regex-срез, чтобы `//` и `/*` внутри строк/template/regex не скрывали остаток строки; добавлены правила против `globalThis['process']`, `Reflect.get(..., 'process')`, `['getBuiltinModule']` и деструктуризации `{ getBuiltinModule }`; canary-проба `--permission` пишет в `os.tmpdir()` вместо `scripts/` (`QDR-28`).
- Расширен `PURE_L1A_TARGETS` с 4 до 8 уже чистых L1a-модулей (`cross-ide-handoff.mjs`, `project-lifecycle.mjs`, `todo-exporters.mjs`, `todo-nlp.mjs` + прежние 4) (`ANT-008`).
- Добавлены `/control-center/src/core/kernel-primitives.mjs` и `/control-center/src/core/platform-adapters.mjs` в `.github/CODEOWNERS` (`ANT-011`).
- В `scripts/verify-audit-registry.ps1` разрешены `orchestrator/test/` и `desktop/test/` для `regressionTestId`, добавлена проверка `PREFLIGHT_MERGE_GROUP_DRIFT` против `.github/workflows/quality-gate.yml`, синхронизирован `config/audit-registry.json` (`mergeGroupTriggerPresentInMain: true`, реальные `regressionTestId`/`guardId` для `O01..O03`, `CC-01`, `G01`).
