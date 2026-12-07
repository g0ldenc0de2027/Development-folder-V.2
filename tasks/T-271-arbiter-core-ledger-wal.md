# T-271 — ARBITER Core Ledger (SQLite WAL), State Machine, Telemetry Store & `df orch` CLI

Статус: done

## Цель

Реализовать фундамент мультиагентной оркестрации ARBITER (Фаза A): локальный транзакционный SQLite WAL ledger (`runtime.sqlite` на базе `node:sqlite` без внешних npm-зависимостей), детерминированную машину состояний (`Task / Assignment / Run`), хранилище телеметрии `model_telemetry_stats`, цепочку целостности событий (`events` SHA-256 hash-chain), защиту от дублей и сбоев (`fencing_token`, CAS `expected_version`, pre-spawn `STARTING`, Sleep/Hibernate clock drift guard, аудит `write_set` коллизий), набор из 5 хаос-тестов и CLI-интеграцию `df orch`.

## Зона файлов

- `orchestrator/package.json`
- `orchestrator/.npmrc`
- `orchestrator/package-lock.json`
- `orchestrator/src/ledger/schema.mjs`
- `orchestrator/src/ledger/db.mjs`
- `orchestrator/src/ledger/state-machine.mjs`
- `orchestrator/src/ledger/telemetry-store.mjs`
- `orchestrator/src/cli.mjs`
- `orchestrator/test/arbiter-ledger.test.mjs`
- `scripts/df.ps1`
- `config/capability-map.json`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `.github/workflows/quality-gate.yml`
- `CHANGELOG.md`
- `tasks/T-271-arbiter-core-ledger-wal.md`
- `tasks/INDEX.md`

## Приёмка

- `orchestrator/` реализован на Node.js ESM + встроенном `node:sqlite` (WAL, `synchronous = FULL`, `foreign_keys = ON`, `busy_timeout = 5000`) без внешних npm-зависимостей и с защитой от путей облачной синхронизации (OneDrive, Dropbox, Google Drive и т.д.).
- Реализованы машина состояний `Task / Assignment / Run`, `write_set` коллизии, `fencing_token`, CAS `expected_version`, идемпотентный `event_id`, SHA-256 hash-chain событий и `model_telemetry_stats` (строгая семантика `enabled + GREEN` / `RED`).
- Все 5 хаос-тестов (`pre-spawn crash recovery`, `10x duplicate idempotency`, `Sleep/Hibernate lease extension`, `fencing token / CAS / write_set / cross-vendor review`, `hash-chain tamper detection + derived status drift + CLI E2E`) проходят через `npm test` в `orchestrator/`.
- Команда `df orch` (`init`, `status`, `events`, `verify-chain`, `stats`, `reconcile`, `lease-info`) интегрирована в `scripts/df.ps1`, документирована в `docs/studio-v3-guide.ru.md` и `docs/studio-v3-guide.en.md`, отражена в `config/capability-map.json`, проверена в `tests/df-cli-regressions.ps1` и подключена в `.github/workflows/quality-gate.yml`.
- `df doctor -Release`, `verify-task-scope.ps1` и `quality-gate.ps1` проходят без ошибок.
