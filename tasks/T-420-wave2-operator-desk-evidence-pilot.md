# T-420 — Wave 2: P08 Evidence Read-Model & Desk Consensus/Outbox, P09 5-Screen Operator Mode, P11 ts-web+py-api Pilot

Статус: merged

## Зона файлов

- `tasks/T-420-wave2-operator-desk-evidence-pilot.md`
- `tasks/INDEX.md`
- `control-center/package.json`
- `control-center/src/core/evidence-read-model.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/views/operator-desk-view.mjs`
- `control-center/test/operator-desk-wave2.test.mjs`
- `scripts/lib/OperatorDesk.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/project-viewer.html`
- `tests/df-desk-checks.ps1`
- `tests/df-factory-regressions.ps1`

## Приёмка

- `P08` Part A (`evidence-read-model.mjs`): чистая read-only проекция поверх `spec/project-evidence.md` вычисляет defined/linked/pass/stale/conflicts и отделяет `G9` от `G10` (`control-center/test/operator-desk-wave2.test.mjs`).
- `P08` Part B (`OperatorDesk.psm1`): проверка достижимости кворума до запуска (`DESK_QUORUM_UNREACHABLE`) и приоритет кворума пресета; анализ полного текста (>509 символов) на расхождения (`divergence_detected`) и отметка непроверенного источника (`unverified_aliases`); привязка `-ProjectRoot` в `Invoke-DfDeskApprove` (`DESK_PROJECT_ROOT_MISMATCH`) и восстанавливаемый `journal_outbox` (`Sync-DfDeskOwnerDecisionsOutbox`) без дубликатов (`tests/df-desk-checks.ps1`).
- `P09` (`operator-desk-view.mjs` + `app.mjs` + `project-viewer.html`): 5 операторских экранов (`Сегодня / Задача / Решение / Проверка и сдача / После выпуска`) в `DF Control Center` в пределах бюджета бандла `AT-DS-11`, доступная клавиатура (`ArrowLeft/ArrowRight`), `aria-live`, сохранение черновика, отсутствие «Одобрить всё», а `scripts/project-viewer.html` помечен как `Legacy Read-Only`.
- `P11` (`ProjectFactory.psm1`): комбинированный профиль `ts-web + py-api` генерирует связанный клиент `src/api-client.ts`, `tests/integration.test.ts`, multi-tenant `py-api` с `X-Org-Id`, `Idempotency-Key`, UTF-8 CSV экспортом и `FR-002` (`tests/df-factory-regressions.ps1`).
- Подтверждено локально в `.worktrees/T-420`: `control-center` (`ds:generate`, `ds:check`, `build`, `npm test`), `df-desk-checks.ps1`, `df-factory-regressions.ps1`, `quality-gate.ps1`, `verify-task-scope.ps1 -TaskId T-420` и `task-worktree-audit.ps1 -Mode Audit`.
