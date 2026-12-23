# Ментальная модель Studio OS V3.27 (Second Brain Synthesis)

- Тип: `mental-model` (сводная рабочая модель для быстрого старта задач).
- Срез: `2026-12-23` (`main` после закрытия 33/33 PR, `T-512`).

## Архитектурное ядро (6 контуров)
1. **CLI (`scripts/df.ps1`):** единый вход на 22 команды, строгий разбор токенов и parity-тест (`df-help-parity.ps1`).
2. **MCP Control Plane (`scripts/df-mcp.ps1`):** 41 инструмент (30 базовых + 4 `orch_*` + 7 `design_*`), SHA-256 пиннинг и привязка сессий для `design_*`/`orch_*`.
3. **DF Control Center (`control-center/`):** 14 модулей, 17 представлений + `SKILLS & RULES`, SSOT Default-Deny (`tool-auth-policy.mjs`), почасовая телеметрия и мультиаккаунтный пул квот (`T-496`), Shared KB Gate и интерактивный Второй мозг (`local-kb-brain.mjs`).
4. **Design System Engine v3:** 18 WCAG/APCA тем, 35 правил Anti-Slop, 14 RTL FSM, `portfolio-registry.mjs` (UUID `lockToken`, `performance.now()`, fail-fast `EACCES`).
5. **Local CI & Studio (`scripts/local-ci/`):** SQLite WAL, операторские сессии + per-request nonce CSP, fail-fast `control.mjs`, матрица `Node 22.13.0` + `24.24.0`.
6. **Desktop Shell, DF Studio Desk & ARBITER:** `/auth/launch` + cookie/CSRF, `ALLOWED_KB_CLASSIFICATIONS` allowlist, blind Round 1 + quorum-синтез, SQLite WAL hash-chained `ARBITER`, `stale_ui_bundle` readiness check.

## Замки качества и память
- **Иммунитет кода:** `audit-registry.json` (12 классов / 30 дефектов), AST boundary guard, `anti-fake-green` Block, `verify-architecture-budget` (`< 1500 LOC`), `DOCS-SSOT`, `merge_group`, `npm ci --ignore-scripts`, 38 параллельных сьютов.
- **Вторая память + Второй мозг:** Dual-KB 2.0 (40 принятых локальных записей, 100% граф и `recheckAfter`; 59 записей общей БЗ) + `Auto-Calibrate` (`ac.cmd`, FTS5, 2-attempt circuit breaker).
- **Быстрый старт любой задачи:** `df doctor` → `df kb brief -Query "<тема>" -IncludeShared -Json` → при сбое `ac.cmd recall "<err>"`.

## Границы `DRAFT / NOT READY` (`v2.0`)
Внешние OCR/ASR-воркеры (Tier C/D), автономный paid `Studio Dispatch` и облачный HSM release signing остаются за рамками готового ядра до закрытия `ADR-01` (30 реальных задач + substrate `>= 0.70`).
