# T-580 — Wave 7B: Close live ECO-1..3 P0 gaps (Auto-Calibrate, Context-Compiler + kb_recall, Zero-Escape v4.0)

- **Статус**: done
- **Ветка**: `task/T-580-wave7b-eco1-3-p0-fixes`
- **Цель**: Закрыть подтверждённые живые пробелы волны 7B поверх уже смердженных PR #470–#480 (`main @ ca33598`).

## Зона файлов

- `orchestrator/src/context/context-compiler.mjs`
- `orchestrator/test/context-providers.test.mjs`
- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbIndexFederation.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/DfMcpToolCall.ps1`
- `scripts/lib/DfCliCommands.ps1`
- `config/capability-map.json`
- `control-center/src/core/df-studio-mcp-catalog.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `scripts/verify-diff-mutation.mjs`
- `scripts/lib/ViewerStudioStatus.psm1`
- `scripts/quality-gate.ps1`
- `tests/df-mcp-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tasks/T-580-wave7b-eco1-3-p0-fixes.md`
- `tasks/INDEX.md`

## Внешние контуры (вне этого репозитория)

- `$HOME/.gemini/config/plugins/auto-calibrate` — ECO-1 (`failureLayer` с обратной совместимостью HMAC, `ac record-pass` с дедупликацией окна, Antigravity `PostToolUse` в `hooks/hooks.json` и `scripts/ac-hook.ps1`, дренаж 30 застрявших событий из `pending.jsonl`).
- `KB-Engine` (соседний репозиторий БЗ) — `tokenBudget` в `kb_mcp.py` (`kb_search`, `kb_context`) с кириллическим весом ~2× (не коммитилось из-за несвязанных правок на `main`).

## Проверка

- `auto-calibrate`: `node --test test/auto-calibrate.test.mjs` (10/10 PASS), `ac flush` (30 drained), `ac episode verify` (33 ok), `ac doctor` (PASS)
- `KB-Engine`: `kb-mcp-regressions.py` (46/46 PASS), `kb-lite-regressions.py` (52/52 PASS)
- `DF V.2 T-580`: `verify-layer-boundaries.mjs` (PASS), `verify-guard-reachability.mjs` (PASS), `verify-test-oracles.mjs --mode block` (PASS), `tests/pbt/zero-escape-pbt.test.mjs` (7/7 PASS), `verify-diff-mutation.mjs --self-test` (PASS, Node 24 `registerHooks`), `orchestrator/test/*.test.mjs` (132/132 PASS)
