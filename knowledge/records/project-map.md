# Карта проекта

Проект — Development Folder V2, переносимый эталон отдельных будущих продуктов.
Требования: spec/ТЗ.md; допуски текущих срезов: spec/СОСТОЯНИЕ.md и spec/local-knowledge.md.
Правила: rules/RULES.md. Актуальный статус и ссылки на PR/CI — в docs/handoff.md; проверка и интеграция — docs/github-workflow.md.
Рабочие команды: docs/development.md, docs/local-knowledge.md и docs/project-viewer.md.

Код будущих продуктов и история старого эталона сюда не переносятся.
Реализовано ядро **Development Folder V3 (Studio OS)**: единый CLI (`scripts/df.ps1`, 17 команд вкл. двустороннюю эволюцию Эталона `df template clone|stamp|diff|capture|push|export|inbox|check-updates|upgrade|rollback`), локальный просмотрщик (`scripts/project-viewer.ps1` + Worklog & Velocity, 18 тем WCAG AA, 10 локалей Rule 15), Dual-KB 2.0 (`scripts/kb.ps1` + `KbIndex.psm1` на `winsqlite3.dll`: Schema 2, FTS5, `AsOf`, граф, `Mental Models`, федеративный поиск `-IncludeShared`, `df kb promote`, `df kb inbox`, `df kb capabilities|ingest` Tier A/B), локальный MCP-сервер (`scripts/df-mcp.ps1`, 30 инструментов) и единая IDE-панель `DF Control Center` (`control-center/`: 5 верхних групп / 15 левых представлений, паспорт сроков/цены, графики Дни/Недели/Месяцы и авто-обнаружение `Projects/*`), фабрика проектов (`df new` на 9 стеков + стартовый план сроков и бюджета `plan/project-plan.json`: TypeScript, Python API/Data, Go, Flutter, Docker, Rust, .NET, DB stack), клиентская сдача (`df handover` clean-room/Git SHA/claims guard), бэкапы (`df backup run|verify|drill|keygen|sign|verify-sig`), аудит цепочки поставок и оффлайн CycloneDX 1.5 SBOM (`df deps audit|sbom`) и полный параллельный `quality-gate.ps1` (31 регрессионный набор + Control Center CI).
Облачные OCR/ASR-воркеры и облачный release signing остаются за базовым контуром на этапе `v2.0`.
Для возвращения в проект прочитайте карточку задачи и docs/handoff.md, затем нужные записи БЗ или вызовите `df doctor` / `df kb recall`.
