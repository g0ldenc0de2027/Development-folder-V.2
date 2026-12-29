# T-588 — Wave 3: Iron Security, Windows Reliability & Clean-Room `agy acp`

- **Статус**: done
- **Ветка**: `task/T-588-wave3-security-windows-reliability-acp`
- **Цель**: Внедрить Wave 3 (железная безопасность и Windows-надёжность): многопроходную редакцию JSON-экранированных PEM-ключей, `DATA_URI`, base64 >= 600c и zero-echo сканер приватности (`DF-SEC-01`, `DF-SEC-09`, `DF-SEC-14`, `IMP-0204`, `IMP-0240`), fail-closed keyed-HMAC denylist leak-guard по staged blobs (`DF-SEC-07`, `IMP-0216`), rotated-secret HMAC diff, closure gate и strict YAML lint (`DF-AGT-07`, `IMP-0221`), чистую политику `agy acp` (`DF-AGT-06`, `IMP-0209`), двухслойные Windows-замки с `StartTime` и retired-mtime fencing (`DF-OBS-10`, `IMP-0235`), ACL/hardlink-безопасную атомарную запись и ReDoS-safe matcher (`DF-AGT-10`, `IMP-0236`), BOM-tolerant слиятель `mcp_config.json` (`IMP-0223`), и PID-reuse-safe завершение дерева процессов без `/T` (`DF-AGT-24`, `DF-SEC-40`, `IMP-0102`, `DF-AGT-28`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `control-center/package.json`
- `control-center/src/core/agy-acp-policy.mjs`
- `control-center/src/core/leak-guard-policy.mjs`
- `control-center/src/core/mcp-client-installer.mjs`
- `control-center/src/core/mcp-installer-plan.mjs`
- `control-center/src/core/process-supervisor.mjs`
- `control-center/src/core/redaction.mjs`
- `control-center/src/core/win-safe-io.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/test/t588-wave3-security-reliability.test.mjs`
- `scripts/verify-staged-leak-guard.mjs`
- `tasks/INDEX.md`
- `tasks/T-588-wave3-security-windows-reliability-acp.md`

## Проверка

- `npm --prefix control-center run ds:check && npm --prefix control-center run ds:audit`
- `npm --prefix control-center run build && npm --prefix control-center test`
- `node scripts/verify-layer-boundaries.mjs`
- `node scripts/verify-no-shelfware.mjs --repo-root . --baseline config/shelfware-baseline.json --mode block`
- `node scripts/verify-guard-reachability.mjs`
- `pwsh -NoLogo -NoProfile -File scripts/verify-architecture-budget.ps1`
- `node scripts/verify-test-oracles.mjs --repo-root . --mode block --baseline config/test-oracle-baseline.json`
- `pwsh -NoLogo -NoProfile -File scripts/verify-tracked-eol.ps1`
