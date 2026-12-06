# T-264 — Sync df help catalog, onboarding guides, secondary docs, spec gates, and Control Center README

Статус: done

## Зона файлов

- `tasks/T-264-docs-help-parity-and-sync.md`
- `tasks/INDEX.md`
- `scripts/df.ps1`
- `control-center/README.md`
- `docs/QUICK-START-AGENT.md`
- `docs/local-knowledge.md`
- `knowledge/README.md`
- `docs/project-viewer.md`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `docs/github-workflow.md`
- `docs/development.md`
- `docs/roadmap.md`
- `docs/handoff.md`
- `knowledge/records/project-map.md`
- `knowledge/catalog.json`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tasks/T-211-spec-readiness-and-docs-v2.md`
- `AGENTS.md`
- `SECURITY.md`
- `tests/df-docs-and-gc-regressions.ps1`

## Приёмка

- Каталог `df help` в `scripts/df.ps1` отражает все актуальные подкоманды и ключевые флаги (`task index`, `spec context-pack`, `gate -Capabilities/-HighTrust/-Strict`, `new -RiskProfile/-ClientContour`, `handover -ClientContour/-VerifyClaims/-CommitSha/-TrackedOnly`), подтверждён паритетным тестом в `tests/df-docs-and-gc-regressions.ps1`.
- Созданы `control-center/README.md` (с зафиксированным `[OWNER-GATE]` `A4` исключением Правила 15 для локального IDE MCP App) и компактный `docs/QUICK-START-AGENT.md`.
- Синхронизированы вторичные и канонические документы (`docs/*`, `knowledge/README.md`, `knowledge/records/project-map.md` + `knowledge/catalog.json`, `spec/СОСТОЯНИЕ.md`, `spec/ТЗ.md` с `g0ldenc0de2027` и `FR-011..015`/`NFR-006..007`/матрицей гейтов `G4/Merge(G7)/G6/G9/G10`, `tasks/T-211-*.md`, `AGENTS.md` и `SECURITY.md`).
- Пройдены `scripts/kb.ps1 check`, `tests/df-docs-and-gc-regressions.ps1`, `tests/quality-gate-regressions.ps1`, `df doctor -Release -Json` и `scripts/quality-gate.ps1` (`QUALITY-GATE=PASS`).
