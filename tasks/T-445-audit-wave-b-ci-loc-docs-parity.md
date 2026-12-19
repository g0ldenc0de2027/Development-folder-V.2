# T-445 — Audit Wave B: CI speedup, df.ps1 LOC split, CSS budget, Backup .lock, and docs parity

Статус: merged

## Зона файлов

- `tasks/T-445-audit-wave-b-ci-loc-docs-parity.md`
- `tasks/INDEX.md`
- `.github/workflows/quality-gate.yml`
- `scripts/quality-gate.ps1`
- `scripts/df.ps1`
- `scripts/lib/DfCliTask.ps1`
- `scripts/lib/StudioBackup.psm1`
- `scripts/verify-studio-registry.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/quality-gate-regressions.ps1`
- `tests/push-size-regressions.ps1`
- `control-center/scripts/build-ui.mjs`
- `control-center/README.md`
- `config/capability-map.json`
- `docs/handoff.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `README.md`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`

## Приёмка

- `quality-gate.yml` разнесён на два параллельных job (`quality-gate` и `control-center-ci`) с SHA-pinned `actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830` (`v4.3.0`, SHA-256 архива PowerShell по-прежнему проверяется перед распаковкой); удалена дублирующая проверка viewer JS-синтаксиса; в `scripts/quality-gate.ps1` обновлены порядок LPT (35/35 наборов сохранены) и сообщение `NOT COVERED`.
- Блок `task` вынесен из `scripts/df.ps1` (`1482 → 784` LOC) в `scripts/lib/DfCliTask.ps1` (`703` LOC); `tests/df-docs-and-gc-regressions.ps1` проверяет кэш patch-id в `DfCliTask.ps1`.
- В `control-center/scripts/build-ui.mjs` лимит `22 KiB` проверяется по минифицированному `df-tokens.css` (запас `~2.7 KiB`); в `scripts/verify-studio-registry.ps1` удалён мёртвый `$dfMatch`; в `scripts/lib/StudioBackup.psm1` добавлен пропуск `.lock` (чтобы `catalog.json.lock` не попадал в бэкапы).
- Синхронизированы живые счётчики и описания (`22` CLI, `34` MCP, `31` локальных / `59` общих записей KB Schema 2, `35` параллельных наборов CI, `17` представлений Control Center, `6/10/15` проверок `df doctor`, `kb:search`, `-RequireSharedKb`, `-ScanVulnerabilities`, `Shared KB Gate`, `workspace-roots.json`) в `config/capability-map.json`, `scripts/df.ps1` help, `docs/handoff.md`, `README.md`, `spec/СОСТОЯНИЕ.md`, `spec/ТЗ.md`, `docs/studio-v3-guide.{ru,en}.md` и `control-center/README.md`.
- Пройдены локальные проверки (`verify-architecture-budget`, `verify-studio-registry`, `design-system.test.mjs`, `build-ui.mjs`, `df-docs-and-gc-regressions.ps1`, полный `pre-push quality-gate` с `actionlint`) и hosted CI.
