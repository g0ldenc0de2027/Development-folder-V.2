# T-614: Wave R0a — MCP Registry, DAG/FSM, Broker SSRF, Win-Safe-IO & Targeted Mutation >=75%

- **Статус**: done
- **Ветка**: `task/T-614-wave-r0a-core-state-registry-security`
- **База**: `main @ 41b5297` (Zero-Recurrence DF v4 Phase 1 barriers live)
- **Закрываемые IMP**: `IMP-0339` (`DF-F01`), `IMP-0343` part 1 (`DF-F13`), `IMP-0348` (`DF-SYS01`), `IMP-0350` (`DF-SYS04/05`), `IMP-0354` (`DF-SEC03/04`, L3 approved), `IMP-0355` (`DF-SEC05`, L3 approved).

## Цель
1. `IMP-0339` (`registry.mjs`, `spec-gate-security.mjs`): исправить семантику `additionalProperties` (сохраняя default-deny при объявленных `properties`), рекурсивную проверку map-схем, `params: { type: 'object', additionalProperties: true }`, заменить `'⚠'` на `'alert'`, добавить entry-point тесты `registry.invokeTool` (`DEBT-010`, `DEBT-019`, `DEBT-037`).
2. `IMP-0348` (`dag-scheduler.mjs`): заменить обратный `splice` в цикле (порча `bestTaskPos`) на безопасную немассиворазрушающую фильтрацию.
3. `IMP-0350` (`state-machine-guards.mjs`, `state-machine.mjs`, `state-machine-lifecycle.mjs`): `markRunSpawned` строго из `STARTING`, строгая проверка `(event_type, task_id, run_id, payload)` для идемпотентности в `pauseRun`, `interruptRun`, `markExternalEffectTimeout`, `openRevision`, `completeRun`, `transitionTask` + net LOC shrink обоих монолитов (`> 1100 LOC`).
4. `IMP-0343` (`DF-F13`, `cli-subcommands-extra.mjs`, `cli.mjs`): убрать `probeKey` и `Boolean(unawaitedPromise)`, добавить `runAdaptersCommandAsync()` с реальным `await runSevenFixtureConformance(...)`.
5. `IMP-0355` (`credential-broker.mjs`): расширить `SENSITIVE_ENV_KEY_RE` (`DATABASE_URL`, `*_PWD`, `*_PASSWD`, `*_BEARER`, `*_CONN*`, `*_HEADER`) и `isRestrictedIpAddress` (`::/96`, `::ffff:0:0:0/96`, Teredo `2001::/32`, `fec0::/10`).
6. `IMP-0354` (`win-safe-io.mjs`, `mcp-client-installer.mjs`): удалить `Atomics.wait`, добавить `acquireTwoLayerWriterLockAsync`, запретить снятие живого lock по возрасту, защитить `.reap` и `.df-bak` (lstat symlink/hardlink + `COPYFILE_EXCL`).
7. Поднять targeted mutation kill rate `>= 75%` на всех 5 затронутых критичных владельцах состояния и сократить `config/remediation-debt-register.json` с `47` до `35` записей.

## Зона файлов
- `config/remediation-debt-register.json`
- `control-center/design-system/ntfs-acl.mjs`
- `control-center/src/core/mcp-client-installer.mjs`
- `control-center/src/core/win-safe-io.mjs`
- `control-center/src/modules/registry.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/test/df-studio-mcp-cockpit.test.mjs`
- `control-center/test/runtime-default-deny-auth.test.mjs`
- `control-center/test/t588-wave3-security-reliability.test.mjs`
- `control-center/test/t605-wave-s2-ntfs-cdp-a11y.test.mjs`
- `control-center/test/v21-resilience.test.mjs`
- `orchestrator/src/adapters/credential-broker.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/src/ledger/state-machine-guards.mjs`
- `orchestrator/src/ledger/state-machine-lifecycle.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/runtime/cli-subcommands-extra.mjs`
- `orchestrator/src/scheduler/dag-scheduler.mjs`
- `orchestrator/test/adapters-and-broker.test.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `orchestrator/test/cli-wave3-subcommands.test.mjs`
- `orchestrator/test/scheduler-dag-and-cr.test.mjs`
- `orchestrator/test/t604-wave-s1-ledger-router.test.mjs`
- `orchestrator/test/t611-dpapi-pipe-broker.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-614-wave-r0a-core-state-registry-security.md`
