# Карта проекта

Проект — Development Folder V2, переносимый эталон отдельных будущих продуктов и ядро **Development Folder V3 (Studio OS `1.0.0-v3.27`)**.
Требования: `spec/ТЗ.md`; допуски текущих срезов: `spec/СОСТОЯНИЕ.md` и `spec/local-knowledge.md`.
Правила: `rules/RULES.md`. Актуальный статус и ссылки на PR/CI — в `docs/handoff.md`; проверка и интеграция — `docs/github-workflow.md`.
Рабочие команды: `docs/development.md`, `docs/local-knowledge.md` и `docs/project-viewer.md`.
Навигация по Второму мозгу проекта: [`second-brain-moc.md`](second-brain-moc.md) и синтез [`second-brain-mental-model-v327.md`](second-brain-mental-model-v327.md).

## Контуры ядра Studio OS V3.27
- **CLI (`scripts/df.ps1`, 22 команды верхнего уровня):** `help`, `version`, `doctor`, `task`, `kb` (вкл. `recall`, `reflect`, `graph`, `radar`, `brief`, `accept`, `capture`, `promote`, `inbox`, `capabilities`, `ingest`), `gate`, `spec`, `pr`, `viewer`, `mcp`, `agents`, `new` (9 стеков), `handover`, `backup`, `deps`, `profile`, `template`, `orch`, `design`, `desk`, `ask`, `approve`.
- **MCP Control Plane (`scripts/df-mcp.ps1`, 41 инструмент):** 30 базовых + 4 read-only `orch_*` + 7 `design_*`, SHA-256 пиннинг каталога инструментов (`config/capability-map.json`) и fail-closed `MCP_CAPABILITY_MAP_INVALID`.
- **DF Control Center (`control-center/`, 14 модулей, 17 представлений + `SKILLS & RULES`):** Default-Deny SSOT (`tool-auth-policy.mjs`), почасовая телеметрия и мультиаккаунтный пул квот (`T-496`), Shared KB Gate с курсорной пагинацией, интерактивный Второй мозг (`local-kb-brain.mjs`), `SafePathIo` / `safeExec` / `safeFetch` IPv6 SSRF, `SqliteIdempotencyStore`.
- **Design System Engine v3 (`control-center/design-system/`):** 18 WCAG/APCA тем, 35 правил Anti-Slop, 14 RTL FSM, `portfolio-registry.mjs` (UUID `lockToken`, монотонный `performance.now()`, fail-fast `EACCES`), двунаправленный DTCG-импортёр, безопасные `--fix` codemods и честный visual gate.
- **Local CI / Studio / Offline Kits (`scripts/local-ci/`):** SQLite WAL-диспетчер, операторские сессии с per-request nonce CSP, fail-fast валидация `control.mjs`, верификация Ubuntu-контейнера, двойная CI-матрица `Node 22.13.0` + `24.24.0`.
- **DF Studio Desk, Desktop Shell и ARBITER (`scripts/lib/OperatorDesk*`, `desktop/`, `orchestrator/`):** blind Round 1 + quorum-синтез, TTL-очистка 90д, Desktop one-time `/auth/launch` + cookie/CSRF + allowlist `ALLOWED_KB_CLASSIFICATIONS`, SQLite WAL hash-chained `ARBITER`, проверка `stale_ui_bundle` в `studio-readiness.ps1`.
- **Dual-KB 2.0 + Auto-Calibrate:** 40 принятых локальных записей (100% покрытие графа связей и `recheckAfter`), 59 канонических записей общей БЗ (переносимый vault), иммунная петля `Auto-Calibrate` (`ac.cmd`, FTS5, 2-attempt circuit breaker).
- **Контроль качества (`quality-gate.ps1`):** `audit-registry.json` (12 классов / 30 дефектов), AST-границы слоёв, `verify-anti-fake-green` Block mode, `verify-architecture-budget` (`< 1500 LOC`), `DOCS-SSOT`, `merge_group` и 38 параллельных регрессионных наборов.

Облачные OCR/ASR-воркеры, автономный paid `Studio Dispatch` и облачный HSM release signing остаются за базовым контуром (`v2.0`, `DRAFT / NOT READY`).
Для возвращения в проект прочитайте карточку задачи и `docs/handoff.md`, затем вызовите `df doctor`, `df kb radar -Json` или `df kb brief -Query "<тема>" -Json`.
