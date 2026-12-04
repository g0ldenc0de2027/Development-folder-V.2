# Карта проекта

Проект — Development Folder V2, переносимый эталон отдельных будущих продуктов.
Требования: spec/ТЗ.md; допуски текущих срезов: spec/СОСТОЯНИЕ.md и spec/local-knowledge.md.
Правила: rules/RULES.md. Актуальный статус и ссылки на PR/CI — в docs/handoff.md; проверка и интеграция — docs/github-workflow.md.
Рабочие команды: docs/development.md, docs/local-knowledge.md и docs/project-viewer.md.

Код будущих продуктов и история старого эталона сюда не переносятся.
Реализованы ядро **Development Folder V3 (Studio OS)**: единый CLI (`scripts/df.ps1`, 15 команд), локальный просмотрщик (`scripts/project-viewer.ps1` + Worklog & Velocity, 18 тем WCAG AA, 10 локалей Rule 15), Dual-KB 2.0 (`scripts/kb.ps1` + `KbIndex.psm1` на `winsqlite3.dll`: FTS5, `AsOf`, граф, `Mental Models`, федеративный поиск `-IncludeShared` и `df kb promote`), локальный MCP-сервер (`scripts/df-mcp.ps1`, 16 инструментов), фабрика проектов (`df new` на 7 стеков: TypeScript, Python, Go, Flutter, Docker, Rust, .NET), клиентская сдача (`df handover`), бэкапы (`df backup`), аудит цепочки поставок и оффлайн CycloneDX 1.5 SBOM (`df deps audit|sbom`) и полный параллельный `quality-gate.ps1`.
Облачные OCR/ASR-воркеры и облачный release signing остаются за базовым контуром на этапе `v2.0`.
Для возвращения в проект прочитайте карточку задачи и docs/handoff.md, затем нужные записи БЗ или вызовите `df doctor` / `df kb recall`.
