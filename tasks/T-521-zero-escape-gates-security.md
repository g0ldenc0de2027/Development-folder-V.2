# T-521 — Zero-Escape Gates v3.0: G-01 closed-world, malfex-guard wiring, Windows ACL, SSRF & gate policy

Статус: done

## Зона файлов

- `tasks/T-521-zero-escape-gates-security.md`
- `tasks/INDEX.md`
- `.github/CODEOWNERS`
- `.githooks/pre-push`
- `config/audit-registry.json`
- `config/gate-policy.json`
- `scripts/quality-gate.ps1`
- `scripts/verify-anti-fake-green.ps1`
- `scripts/verify-layer-boundaries.mjs`
- `scripts/verify-guard-reachability.mjs`
- `tests/gate-attacks/run-gate-attacks.mjs`
- `tests/df-layer-boundary-checks.ps1`
- `tests/df-anti-fake-green-checks.ps1`
- `tests/quality-gate-regressions.ps1`
- `orchestrator/src/runtime/malfex-guard.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `orchestrator/src/context/context-compiler.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/test/windows-runtime-and-git.test.mjs`
- `orchestrator/test/orch-conformance-28.test.mjs`
- `control-center/scripts/zcode-cli.mjs`
- `control-center/test/zcode-cli-security.test.mjs`
- `control-center/package.json`
- `control-center/src/core/platform-adapters.mjs`
- `control-center/test/platform-adapters.test.mjs`

## Приёмка

- G-01 closed-world (`M2-P0-01`, `M2-P1-01`, `M2-P1-02`): `verify-layer-boundaries.mjs` строит транзитивный граф импортов `control-center/src/core/`, вычисляет полный набор IO-модулей (20+ вместо ручных 8), ловит `[][k][k]`, `['con'+'structor']`, `{ constructor: C }`, `g.process['get'+'BuiltinModule']`, `import { LocalCasCache } from './cache-engine.mjs'` и `G01-UNDECLARED-PURE`, а `node:vm` null-prototype self-test подтверждает отсутствие `process`.
- `malfex-guard` (`M2-P1-03`, `M2-P1-04`): реальная HMAC-SHA256 проверка `policySignature` (`timingSafeEqual`) вместо regex 64 hex; все защитные экспорты подключены к production-путям (`process-runner.mjs`, `context-compiler.mjs`, `cli.mjs`), `verify-guard-reachability.mjs` проверяет достижимость из production entrypoints.
- `tests/gate-attacks/run-gate-attacks.mjs`: RED attack corpus проходит в `quality-gate.ps1` на чистых встроенных модулях Node 24.
- `zcode-cli.mjs` (`M2-P2-03`): отказ от symlink/reparse point, валидация предсуществующего 64-hex секрета, `.NET SetAccessRuleProtection($true, $false)` на каталоге до создания файла и на самом файле (`owner`, `SYSTEM`, `Administrators` only); поведенческий тест `zcode-cli-security.test.mjs`.
- SSRF (`M2-P2-06`): блокированы `::/96` (IPv4-compatible), Teredo `2001::/32`, `fec0::/10`, `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `192.88.99.0/24`.
- Gate integrity (`M2-P2-01`, `M2-P2-02`, `M2-P2-07`, `M2-P2-08`, `M2-P3-01`, `M2-P3-03`, `M2-P3-04`, `M2-P3-09`): `config/gate-policy.json`, дефолт `Block` в `verify-anti-fake-green.ps1`, всегда исполняемый `G04-NO-BOOL-PARAM` с per-file baseline (32), расширенный `G04-NO-ENCODED-CMD`, `G05-MISSING-SOURCE-ROOT`, без fail-open `Test-Path` в `quality-gate.ps1`, `.githooks/pre-push` вызывает `$gate_root/scripts/quality-gate.ps1`, `CODEOWNERS` + `tier3RequiredPaths` защищают `.githooks/**`, `runtime-support.json`, `gate-policy.json`, `tests/gate-attacks/**`, `tasks/INDEX.md` синхронизирован (`T-464` в таблице `done`).
