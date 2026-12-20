# DF Control Center (`v1.0.0`)

Unified MCP App (`df-control-center`) for monitoring and operating `Development folder V.2` and the local Multi-AI Fleet inside Antigravity / MCP-capable IDEs.

## Architecture

- `src/server/mcp-server.mjs` — MCP stdio server using `fileURLToPath(import.meta.url)` entrypoint resolution (safe for paths with spaces and Cyrillic); the local HTTP bridge and desktop shell route are served separately by `desktop/src/main.mjs`.
- `src/modules/` — Modular domain panels and tool handlers across 17 domain modules (`mission-control`, `todo-planner`, `project-analytics`, `fleet-models`, `fleet-cockpit`, `usage-economics`, `queue-workbenches`, `logs-scoreboard`, `pr-release-gate`, `projects-factory`, `spec-gate-security`, `knowledge-base`, `backup-handover`, `template-evolution`, `extensions-system`, `design-system`, `skill-quarantine`) with schema validation, confirmation gating in `modules/registry.mjs`, `Projects/*` Day-1 auto-discovery (`origin: workspace_auto`), and two-way sync of `plan/project-plan.json` via `app_save_project_plan`.
- `src/core/` — Config store (CAS persistence + `projectPlans`, explicit `unavailable` status per `FR-009` when `kbRoot` is unreachable without silent fallback), local SQLite WAL + FTS5 personal planner engine (`todo-store.mjs`) & pure RU/EN NLP parser (`todo-nlp.mjs`), pure Day-1 schedule & cost estimator (`project-lifecycle.mjs`: milestone roadmap, SPI, burndown, daily/weekly/monthly/all aggregation), live `ProjectViewerBridge` (`project-viewer-bridge.mjs`) exposing `ProjectProgress`/`ProjectForecast`/`ProjectCost`/`ProjectVelocity` data without duplicating formulas, streaming incremental telemetry collector (`telemetry-collector.mjs`), bounded `df-runner.mjs` (`processOk`/`payloadValid`/`gateStatus`/`timedOut`), LRU-bounded `process-supervisor.mjs`, loopback/HTTPS CSRF allowlist (`adapters.mjs`), and extended secret redaction (`redaction.mjs`).
- `src/ui/` — Interactive bundled MCP App with two-level navigation (top horizontal primary menu across 5 groups + contextual left vertical submenu across 17 views, `todo-view.mjs`, `analytics-views.mjs`, `delivery-views.mjs`, `engineering-views.mjs`, `operations-views.mjs`, `shared-kb-gate.mjs`, `components.mjs`, `app.mjs`, `transport.mjs`) with single-flight + sequence-guarded polling, portable Shared KB Gate (`workspace-roots.json` in `${PLUGIN_DATA}`, `kb promote` UI, optional `DF_REQUIRE_SHARED_KB=1`), optional offline Trivy CVE checkbox (`-ScanVulnerabilities`), and `esc()` HTML escaping against stored XSS.
- `scripts/` — `build-ui.mjs`, `todo-cli.mjs` (UTF-8 Base64 CLI bridge to `todo-planner.sqlite`), and `win-quick-capture.ps1` (optional native Windows WPF global-hotkey `Ctrl+Alt+Space` top-most capture overlay + tray icon).
- `package-lock.json` & `default-extensions.json` — Exact dependency pins (`@modelcontextprotocol/ext-apps`, `@modelcontextprotocol/sdk`, `zod`, `esbuild`) and shipped default extension registry.

## Оценка труда по периодам / Labor estimates by period

**RU.** На вкладке хода разработки смена масштаба не меняет оценку труда по всему полученному срезу. Два дня по 15 минут при ставке 1 500 ₽/ч дают 375 + 375 = 750 ₽. Это оценка активности, не подтверждённая затрата. В таблице видны последние 60 периодов; итог включает все полученные дни.

Считаются исходные минуты, а в старых записях без этого поля — часы. Цена не вычисляется из отображаемых округлённых часов. Для каждой строки берётся разница округлённых накопленных сумм: до целого рубля, для долларовой оценки отдельно до цента. Остаток округления может изменить одну строку на рубль или цент. Нулевая ставка и нулевая длительность допустимы. Пробел в длительности оставляет итог неизвестным, но не отменяет оценку других дней. Пометка «—» не означает ноль.

**EN.** The labor estimate uses source minutes (legacy hours only when the minutes field is absent), not displayed hours. The last 60 periods are shown; the total covers the received snapshot. Rows use differences between rounded running totals, in whole rubles and, separately, USD cents. Zero is valid. Missing time leaves the snapshot estimate unknown, not free. This estimate does not confirm an expense.

## Сводка задач Viewer / Viewer task summary

Сводка учитывает все задачи проекта, полученные от Viewer. Подробности доступны для первых 350 задач в исходном порядке. Поэтому заблокированная задача за пределами списка видна в счётчике, но не в самом списке.

The summary counts every task received for the project. Details cover the first 350 tasks in their original order. A blocked task beyond that preview still counts toward the total number of blockers.

## Prerequisites & Commands

- **Runtime:** `Node >= 22.13.0`, `npm >= 10.0.0` (verified against `config/runtime-support.json` by `df doctor -Release`), `PowerShell >= 7.6.10`.
- **Install & Verify (fresh clone):**

```powershell
cd control-center
npm ci
npm run setup:dev
```

Equivalent explicit pipeline (`ds:generate` must run before `build`; CI runs `ds:check` independently to catch token drift):

```powershell
cd control-center
npm ci
npm run ds:generate
npm run ds:check
npm run build
npm test
```

- **Install Plugin Update (staging + build/test + atomic swap with rollback):**

  Run this step from the repository root. If you are still in `control-center` after the previous block, run `cd ..` first.

  Выполняйте этот шаг из корня репозитория. Если после предыдущего блока вы остались в `control-center`, сначала выполните `cd ..`.

```powershell
pwsh -NoProfile -File scripts/install-control-center.ps1 -PluginDir "<plugin-install-dir>"
```

## Рабочий календарь / Working calendar

**RU.** `df new` и `app_save_project_plan` считают день старта первым, если он рабочий. При 5 днях неделя идёт с понедельника по пятницу, при 6 включает субботу, при 7 — воскресенье. Праздники отдельно не вычитаются. В общем диапазоне параметров часы плана и часы в день сначала округляются до десятых, резерв — до целого процента. Ровно половина округляется вверх: 2,05 ч → 2,1 ч, 0,5% → 1%. Рабочие дни округляются вверх сначала из часов, затем повторно после применения процентного буфера. Недели отчёта используют год ISO из четырёх цифр, например 01.01.0100 входит в 0099-W53. При старте 07.12.2026, семи рабочих днях и одном часе в день планы на 15 001 и 15 002 ч заканчиваются 01.01.2068 и 02.01.2068. Если расчёт выходит за пределы четырёхзначного года, сохранение отклоняется (`FACTORY_PLAN_DATE_OUT_OF_RANGE` или `PLAN_DATE_OUT_OF_RANGE`); ранее записанные сроки не пересчитываются автоматически.

**EN.** Both tools count a working start date as day one. Weeks start on Monday and include the first 5, 6 or 7 days with no holiday calendar. For inputs in the shared range, round planned hours and daily capacity to tenths and the buffer to a whole percent, with ties rounded up (2.05 h → 2.1 h; 0.5% → 1%). Round up the hour-based day count first, then the buffered day count. Weekly reports use four-digit ISO week years: 0100-01-01 belongs to 0099-W53. Both the base and buffered dates must fit years 0001–9999 before saving. Existing dates are not automatically rewritten.

## Security & Supply-Chain Controls

- **Tool Input & AuthZ:** Control Center checks arguments with its own `validateToolArgs` helper. For module tools, [`invokeTool`](src/modules/registry.mjs) checks the supported subset of each tool’s `inputSchema`. The [built-in dashboard tools](src/server/mcp-server.mjs) call the same helper directly. Write authorization and any required confirmation are separate server-side checks.
- **CTRL-03 Protected Paths:** Paths are normalized with `path.posix.normalize` before protected-path checks (`ctrl03Safe` computed from explicit `writeSet`, `testCommand` restricted by allowlist).
- **CSRF & Secret Hygiene:** CSRF tokens are sent only over loopback/HTTPS origins; `redaction.mjs` strips AWS/Google keys, bearer tokens, bare JWTs, lowercase passwords, and connection strings.
- **Supply Chain:** `control-center/package-lock.json` is tracked under `.github/dependabot.yml` (`npm` ecosystem) and scanned by `df deps audit` + hosted CI (`npm ci && npm run ds:check && npm run build && npm test`).

## Configuration lock recovery

Concurrent writers wait for the config lock. An interrupted process can leave
a `control-plane-config.json.lock` file. The lock records the process ID and
acquisition time when owner metadata could be written. Stop all Control Center
processes and local config writers and confirm they have exited before
removing an abandoned lock. After `CONFIG_LOCK_RELEASE_FAILED`, check the
configuration before retrying because the preceding write may have succeeded.


## Rule 15 Internationalization Exception (`[OWNER-GATE] A4`)

Per approved owner decision **`A4`**, DF Control Center (`control-center/`) is a local developer-only IDE MCP App intentionally delivered with Russian UI labels on the owner's workstation and therefore carries an explicit Rule 15 exemption in `spec/ТЗ.md` (`NFR-006`). End-user / portable dashboard UI in `scripts/project-viewer.html` maintains full 10-locale Rule 15 localization (`87` keys × `10` locales = `870` strings).

## Проверка происхождения установки

В установленной папке `.df-control-center-managed` содержит SHA исходной ревизии, статус исходников, SHA-256 lockfile и SHA-256 файла `install-manifest.json`. Пересчитайте хеш манифеста, затем хеш каждого указанного в нём файла. Список включает скопированные исходники и `dist/app.html`. При установке из рабочего дерева Git копируются отслеживаемые и неигнорируемые файлы из каталогов поставки. Локальная конфигурация путей и установленные зависимости верхнего уровня в манифест не входят. При установке из экспорта без собственного рабочего дерева Git ревизия остаётся неизвестной. Если npm создаёт lockfile, его хеш тоже записывается.

`sourceState: clean` означает, что установщик увидел один HEAD и чистое состояние исходников Control Center, конфигурации расширений и скрипта установки до и после сборки. `modified` отмечает обнаруженные локальные изменения, `unavailable` — отсутствие подтверждённой ревизии. Это локальная запись для сверки файлов. Доверенный экземпляр манифеста следует сохранить вместе со свидетельствами выпуска. `dependencyMode` показывает способ подготовки зависимостей, а `testsPassed: null` означает, что тесты при установке пропущены.
