# T-590 — Wave A: Economy Cache, Multi-Signal Router, Code Graph Fence, Structural Diff & Secret-Safe Task Hasher

- **Статус**: done
- **Ветка**: `task/T-590-wave-a-economy-codegraph-diff-ci`
- **Цель**: Внедрить Wave 7 / Волна A (clean-room реализации): length-framed SHA-256 ключи кэша (`DF-SEC-70`), двухгейтовая copy-on-write инъекция prompt-cache breakpoints до 4 маркеров (`DF-TOK-14`, `AP-095`), многосигнальный роутер с `decisionTraces` и `429` backpressure при перегрузке (`DF-TOK-15`, `AP-096`), секрето-безопасный content-addressed `TaskHasher` с тримодовыми зависимостями `Hash|Outputs|Ignored` (`DF-REL-36`, `DF-REL-37`, `AP-107`), структурный delimiter-aware diff `PopBoth/PopEither` с кэшем конфигов и честным line fallback (`DF-OSN-07`, `DF-OBS-32`, `AP-090`), единый проход диаграмм Mermaid (`DF-MEM-15`) и эксклюзивный publication-fence для воркера графа (`DF-OBS-31`, `AP-089`), плюс явный `fallbackHint` для неинициализированного Token Craft DB.

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/code-graph-parser.mjs`
- `control-center/src/core/code-graph-store.mjs`
- `control-center/src/core/structural-ast-diff.mjs`
- `control-center/src/core/token-craft-telemetry.mjs`
- `control-center/src/core/wave-a-economy-cache.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/test/t590-wave-a-economy-codegraph-ci.test.mjs`
- `orchestrator/src/router/six-step-router.mjs`
- `orchestrator/test/t590-wave-a-router.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-590-wave-a-economy-codegraph-diff-ci.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit && npm --prefix control-center run build && npm --prefix control-center test`
- `npm --prefix orchestrator test`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
