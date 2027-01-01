# T-609 — Release Hygiene, Task Card Status Parser Fix & INDEX Cleanup

Статус: done
- **Ветка**: `task/T-609-release-hygiene-and-status-parser`
- **Цель**:
  1. Исправить парсеры статуса карточек задач `Get-DfTaskCardStatus` (`scripts/lib/DfCliHelpers.psm1`) и `readTaskCardStatus` (`control-center/src/core/task-card-status.mjs`), чтобы распознавать формат `- **Статус**: done` (двоеточие снаружи bold), и устранить `15` ложных `unknown` в `tasks/INDEX.md`.
  2. Исправить статус `T-579` (`unknown` → `done`) в `tasks/archive/rollup-T-001-T-589.md` и пересобрать `tasks/INDEX.md` через `df task index -Write`.
  3. Добавить регрессионные тесты в `tests/df-cli-regressions.ps1` и `control-center/test/historical-regressions.test.mjs`.

## Зона файлов

- `control-center/src/core/task-card-status.mjs`
- `control-center/test/historical-regressions.test.mjs`
- `scripts/lib/DfCliHelpers.psm1`
- `tasks/INDEX.md`
- `tasks/T-609-release-hygiene-and-status-parser.md`
- `tasks/archive/rollup-T-001-T-589.md`
- `tests/df-cli-regressions.ps1`

## Проверка

- `pwsh -NoProfile -File scripts/df.ps1 task index -Write` — `totalTasks: 20`, `statusCounts: { done: 20 }`, `0` `unknown`.
- `pwsh -NoProfile -File tests/df-cli-regressions.ps1` — PASS (включая новый кейс двоеточия снаружи bold).
- `node --test control-center/test/historical-regressions.test.mjs` — PASS (`13/13`, включая `HR-13`).
- `npm --prefix control-center run build` — PASS (`dist/app.html` 1331 KB, `dist/token-watch.html` 389 KB).
- `npm --prefix control-center test` — PASS (`688/694` до сборки `dist/`, после сборки: `t605` `5/5`, `control-center` + `design-system` + `t579` `263/263`).
- `npm --prefix control-center run ds:check` — PASS (6 файлов, 18047 B, 114 контрастных пар, 18 схем).
- `npm --prefix control-center run ds:audit` — PASS (**10.0/10 PREMIUM**, blockers: 0).
- `npm --prefix desktop test` — PASS (`31/31`).
- Read-only cross-family review (Codex `gpt-6.3-astra`) — 0 дефектов кода/regex/EOL.
