# T-493 — Harden Desktop launch/KB isolation, installer upgrades, readiness freshness, inbox pagination, and Local CI evidence (D01–D03, K02, K04, LCI-P2-2)

Статус: done

## Зона файлов

- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `scripts/build-desktop-installer.ps1`
- `scripts/studio-readiness.ps1`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/ui/views/shared-kb-gate.mjs`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/test/shared-kb-vault.test.mjs`
- `scripts/local-ci/evidence.mjs`
- `scripts/local-ci/controller.test.mjs`
- `tests/desktop-installer-checks.ps1`
- `tests/df-t493-desktop-readiness-checks.ps1`
- `tasks/T-493-desktop-readiness-kb-evidence.md`

## Приёмка

- D01: `desktop/src/main.mjs` при standalone-запуске (`!process.send`) выводит одноразовый `runtime.launchUrl` без утечки постоянного `runtime.token`; `resolveDesktopUiBundle()` проверяет кандидаты через `validateSafeLocalFile()`, отклоняет пустые/0-байтные/ссылочные файлы и откатывается к следующему кандидату или built-in fallback shell.
- K02: `desktop/src/main.mjs` добавляет `'project-confidential'` в `BLOCKED_KB_CLASSIFICATIONS`; при повреждённом/не-объектном существующем `workspace-roots.json` возвращает `status: 'invalid'` (fail-closed, сохраняя поведение при отсутствии файла); общий валидатор `collectionId`/`projectId` требует хотя бы один ID и полное совпадение всех заданных ID с `vaultProjectId`; `searchDesktopSharedKb()` изолирует оба `scope === 'local'` и `scope === 'project'`.
- D02: `scripts/build-desktop-installer.ps1` разделяет инвентаризацию установленной и входящей версий (`shell-only <-> full-with-ui`), удаляет устаревший управляемый `ui/app.html` при downgrade, журналирует свежую установку для отката при частичном сбое и упаковывает дерево IExpress с сохранением подкаталогов (`payload.zip` + bootstrap).
- D03: `scripts/studio-readiness.ps1` требует `$transportCheck -ceq 'pass'` для `full-with-ui` (отсутствие `desktop/src/main.mjs` или `node` даёт `fail`), проверяет актуальность `control-center/design-system/dist/*` и `control-center/dist/app.html` относительно исходников (без поломки синтетических фикстур без `src/`).
- K04: `control-center/src/modules/knowledge-base.mjs` описывает `cursor` и `limit <= 100` в `inputSchema` (сохраняя `recall <= 30`), не изменяя `shared-kb-inbox.mjs` (чтобы избежать конфликта с PR `#428`); `shared-kb-gate.mjs` и `app-click-handler.mjs` добавляют пагинацию входящих (Prev/Next, диапазон, reset после triage/vault switch) и пересобирают `control-center/dist/app.html`.
- LCI-P2-2: `scripts/local-ci/evidence.mjs` строго привязывает `readCounts(output)` к строкам сводки Node test runner (`^(?:ℹ|#)\s+${key}\s+(\d+)\s*$`) после нормализации CRLF и допускает ограниченный перекос часов Windows↔WSL (`<= 5000 ms`) только на межхостовой границе для `os === 'linux'`.
- Все изменённые файлы кода строго `<= 1500 LOC`.
- Проверки: `desktop/test/desktop.test.mjs`, `control-center` (`ds:check`, `build`, `npm test`), `scripts/local-ci/*.test.mjs`, `tests/desktop-installer-checks.ps1` (вкл. `tests/df-t493-desktop-readiness-checks.ps1`), `tests/df-profile-regressions.ps1`, `tests/df-architecture-checks.ps1`, LF EOL, `git diff --check`, `TASK-SCOPE=PASS`, `WORKTREE-AUDIT=PASS`.
