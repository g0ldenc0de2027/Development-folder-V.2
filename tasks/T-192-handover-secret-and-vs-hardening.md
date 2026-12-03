# T-192 — Harden ProjectHandover .vs exclusion and modern secret patterns

Статус: in_progress

## Зона файлов

- `tasks/T-192-handover-secret-and-vs-hardening.md`
- `scripts/lib/ProjectHandover.psm1`
- `tests/df-handover-regressions.ps1`

## Приёмка

- `scripts/lib/ProjectHandover.psm1` исключает каталог `.vs` и проверяет современные паттерны секретов (`npm_`, `AIza`, `xox[baprs]-`, `sk_live_`/`rk_live_`).
- `tests/df-handover-regressions.ps1` проверяет исключение `.vs/v17/workspace.suo` и блокировку современных паттернов секретов (`HANDOVER_SECRET_DETECTED`).
- Все локальные и hosted `quality-gate` проверки и `df doctor -Release` зелёные.
