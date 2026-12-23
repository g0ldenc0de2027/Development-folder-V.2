# Карта содержания Второго мозга (MOC)

Единая навигационная карта всех **40** принятых локальных записей `knowledge/catalog.json` (Schema 2) по 7 доменам знаний.
Связанные точки входа: [`project-map.md`](project-map.md) и синтез [`second-brain-mental-model-v327.md`](second-brain-mental-model-v327.md).

## 1. Архитектура, ADR и ядро V3
- `local-first` — [`local-first.md`](local-first.md) (ADR: локальная работа и переносимость)
- `swarm-boundaries` — [`swarm-boundaries.md`](swarm-boundaries.md) (ADR: границы знаний и оперативной памяти команды)
- `control-center-architecture-security` — [`control-center-architecture-security.md`](control-center-architecture-security.md) (ADR: 14 модулей Control Center, Default-Deny SSOT, SSRF, телеметрия)
- `local-ci-studio-offline-architecture` — [`local-ci-studio-offline-architecture.md`](local-ci-studio-offline-architecture.md) (ADR: Local CI, Studio, operator sessions, Node matrix)
- `project-map` — [`project-map.md`](project-map.md) (Карта проекта Studio OS V3.27)
- `second-brain-mental-model-v327` — [`second-brain-mental-model-v327.md`](second-brain-mental-model-v327.md) (Ментальная модель Studio OS V3.27)
- `second-brain-moc` — [`second-brain-moc.md`](second-brain-moc.md) (эта карта содержания)

## 2. Control Center, Design System и UI/UX
- `design-system-engine-v3` — [`design-system-engine-v3.md`](design-system-engine-v3.md) (18 тем, 35 правил Anti-Slop, 14 FSM, portfolio lock)
- `ui-ux-modern-craft-canon` — [`ui-ux-modern-craft-canon.md`](ui-ux-modern-craft-canon.md) (Канон современного UI/UX и премиального ремесла)

## 3. Desktop Shell, Studio Desk и оркестратор ARBITER
- `operator-desk-and-multi-ai-fleet` — [`operator-desk-and-multi-ai-fleet.md`](operator-desk-and-multi-ai-fleet.md) (DF Studio Desk и Multi-AI Lead Mode)
- `desktop-shell-and-arbiter-runtime` — [`desktop-shell-and-arbiter-runtime.md`](desktop-shell-and-arbiter-runtime.md) (Desktop `/auth/launch`, allowlist БЗ, ARBITER WAL, `stale_ui_bundle`)
- `agent-orchestration-archive` — [`agent-orchestration-archive.md`](agent-orchestration-archive.md) (Архив и синтез T-013)

## 4. Инженерные уроки, Git и иммунная петля
- `zero-audit-debt-and-immune-lessons` — [`zero-audit-debt-and-immune-lessons.md`](zero-audit-debt-and-immune-lessons.md) (Zero-Audit-Debt v2.1, `Auto-Calibrate`, уроки `T-461..T-511`)
- `task-isolation` — [`task-isolation.md`](task-isolation.md) (Отделение задач до правок)
- `task-worktree-recovery` — [`task-worktree-recovery.md`](task-worktree-recovery.md) (Глобальный контроль linked worktrees)
- `git-attribution-worktrees` — [`git-attribution-worktrees.md`](git-attribution-worktrees.md) (Безопасная Git identity)
- `git-unicode-paths` — [`git-unicode-paths.md`](git-unicode-paths.md) (Кодовая страница консоли и Git-пути)
- `git-windows-path-budget` — [`git-windows-path-budget.md`](git-windows-path-budget.md) (UTF-8 byte limit для `GIT_DIR`)
- `git-fixture-config-isolation` — [`git-fixture-config-isolation.md`](git-fixture-config-isolation.md) (Изоляция Git config в fixtures)
- `v314-lifecycle-and-dogfooding-lessons` — [`v314-lifecycle-and-dogfooding-lessons.md`](v314-lifecycle-and-dogfooding-lessons.md)
- `v315-intake-contract-and-gherkin-scaffold` — [`v315-intake-contract-and-gherkin-scaffold.md`](v315-intake-contract-and-gherkin-scaffold.md)
- `v317-layer-a-contracts-safeguards-and-governance` — [`v317-layer-a-contracts-safeguards-and-governance.md`](v317-layer-a-contracts-safeguards-and-governance.md)

## 5. Оперативные наблюдения и калибровка
- `audit-intake-calibration-rule` — [`audit-intake-calibration-rule.md`](audit-intake-calibration-rule.md)
- `review-intake-verify-tracker` — [`review-intake-verify-tracker.md`](review-intake-verify-tracker.md)
- `multi-project-kb-parallel-isolation` — [`multi-project-kb-parallel-isolation.md`](multi-project-kb-parallel-isolation.md)
- `orchestrator-arbitrary-project-kb-routing` — [`orchestrator-arbitrary-project-kb-routing.md`](orchestrator-arbitrary-project-kb-routing.md)

## 6. Исследования БЗ и памяти агентов
- `kb-system-architecture-research` — [`kb-system-architecture-research.md`](kb-system-architecture-research.md)
- `local-kb-file-ingestion` — [`local-kb-file-ingestion-research-2026-11-18.md`](local-kb-file-ingestion-research-2026-11-18.md)
- `agent-memory-sync-synthesis` — [`agent-memory-sync-synthesis.md`](agent-memory-sync-synthesis.md)
- `agent-memory-bridge-execution` — [`agent-memory-bridge-execution.md`](agent-memory-bridge-execution.md)
- `agent-memory-sync-patterns` — [`agent-memory-sync-patterns.md`](agent-memory-sync-patterns.md)

## 7. Исследования оркестрации, координации и безопасности
- `agent-workflow-research` — [`agent-workflow-research.md`](agent-workflow-research.md)
- `agent-workflow-coordination-r1` — [`agent-workflow-coordination-r1.md`](agent-workflow-coordination-r1.md)
- `agent-workflow-source-ip` — [`agent-workflow-source-ip.md`](agent-workflow-source-ip.md)
- `agent-coordination-research` — [`agent-coordination-research.md`](agent-coordination-research.md)
- `agent-coordination-solutions` — [`agent-coordination-solutions.md`](agent-coordination-solutions.md)
- `agent-admission-coordination` — [`agent-admission-coordination.md`](agent-admission-coordination.md)
- `agent-source-review-runtime` — [`agent-source-review-runtime.md`](agent-source-review-runtime.md)
- `credential-brokering-research` — [`credential-brokering-research.md`](credential-brokering-research.md)
- `progress-and-eta-research` — [`progress-and-eta-research.md`](progress-and-eta-research.md)
