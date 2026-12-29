# T-587 — Wave 2: Second Brain 2.0 (Hybrid RRF, Pointer Receipts, Reversible Consolidation, Auto-Calibrate 2.0)

- **Статус**: done
- **Ветка**: `task/T-587-wave2-second-brain-and-auto-calibrate`
- **Цель**: Внедрить Wave 2 («Второй мозг 2.0»): гибридный RRF-поиск с `int16`-векторами, безопасным RU/EN стеммингом, декомпозицией длинных промптов и round-robin квотированием (`DF-MEM-08`, `IMP-0222`, `IMP-0231`, `IMP-0206`), pointer-only SHA-256 provenance receipts и обратимую Sleep Consolidation (`DF-MEM-09`, `DF-MEM-11`, `IMP-0228`, `IMP-0230`), Zero-LLM политику памяти и death-condition (`IMP-0229`, `IMP-0215`), авто-промоут Журнала в `local_kb`, а также обновление локального плагина `auto-calibrate` v2.0 (`ac prune --pareto`, `death-condition`, `ScoutWatch`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/fleet-prompt-runner.mjs`
- `control-center/src/core/kb-hybrid-search.mjs`
- `control-center/src/core/kb-provenance-consolidation.mjs`
- `control-center/src/modules/improvement-journal.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/test/t587-wave2-second-brain.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-587-wave2-second-brain-and-auto-calibrate.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit`
- `npm --prefix control-center run build && npm --prefix control-center test`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-guard-reachability.mjs`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
- `npm --prefix ~/.gemini/config/plugins/auto-calibrate test`
