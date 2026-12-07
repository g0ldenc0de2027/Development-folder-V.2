# T-287 — Самоэволюция навыков (SkillRL, SkillsBench), Би-темпоральная БЗ (OptMem TREE) и Freshness Radar

Статус: done

## Цель

Превратить базу знаний и библиотеку скиллов из пассивного архива в самообучаемую, защищённую от отравления (`OWASP ASI06`) и контролируемую по бюджету подсистему: внедрить дистилляцию сбоев `SkillRL`, экономный оффлайн-промоушен `SkillsBench`, би-темпоральные связи (`valid_at` + `tx_at`) и автоматический `Freshness Radar`.

## Ключевые механизмы и доноры

- **Живое рождение навыков и `SkillRL` (`agentskills.io`, `Voyager`, `SkillRL`, `Gemini-4-Hydrogen §7.4`):** создание `SKILL.md + scripts/ + references/ + evals/` при нехватке навыка или после разбора сбоя (`Recursive Error Distillation` — перевод ошибок в явные негативные ограничения). Старт строго в `QUARANTINE` (`auto-load = OFF`) со сканированием BiDi/curl/rule-override (`snyk/agent-scan`), затем 1-shot sandbox replay -> `CANDIDATE`.
- **Экономный `SkillsBench` и 14-дневная консолидация:** полноценный A/B-прогон (`без навыка vs с навыком`) выполняется **только оффлайн** и только для кандидатов с **`reuse_count >= 3`** (снижение затрат токенов в 10×). Регулярная консолидация каждые 14 дней (`Tier 3 Project -> Tier 2 Stack -> Tier 1 General`), лимит `<= 3` скилла / `<= 1500` токенов на запуск и мягкий `tombstoned`-архив без удаления истории.
- **Би-темпоральная БЗ, `OptMem TREE/` и `Freshness Radar` (`getzep/graphiti`, `letta-ai/letta`, концепция `VictorTaelin/OptMem`):** хранение рёбер с двойной шкалой времени (`valid_from / valid_to` — актуальность в версиях стеков; `tx_from / tx_to` — история БЗ) поверх `SQLite FTS5` и текстового канона `knowledge/records/`. Регулярный `Freshness Radar` сверяет `stale_after`, хеши источников и `lockfiles`, переводя устаревшие записи в `STALE_REVIEW_REQUIRED`.
- **Safe Sanitizer промоушена (`Local KB -> Global Shared KB`):** автоматическая очистка черновиков из `inbox` от доменной привязки проекта, путей хоста и секретов (`Gitleaks`), фиксация `origin_commit_sha` и принятие в канон строго через `Single-Writer` (`kb_inbox` accept).

## Зона файлов

- `scripts/lib/KbIndex.psm1`
- `scripts/lib/KbSanitizer.psm1`
- `orchestrator/src/skills/skill-lifecycle.mjs`
- `orchestrator/src/skills/skill-scanner.mjs`
- `orchestrator/test/skills-and-bitemporal-kb.test.mjs`
- `tasks/T-287-skillrl-bitemporal-kb-and-freshness-radar.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- Новый навык не попадает в автоматический контекст `ctxpack.json` до прохождения сканера `QUARANTINE`, 1-shot sandbox replay (`CANDIDATE`) и оффлайн A/B `SkillsBench` при `reuse_count >= 3`.
- Би-темпоральный запрос на историческую дату (`AsOf`) возвращает точный срез без утечки более поздних или отозванных записей, а изменение lockfile/версии стека переводит зависимую запись БЗ в `STALE_REVIEW_REQUIRED`.
- `Sanitizer` блокирует промоушен записи, содержащей путь хоста или секрет, и принудительно привязывает `origin_commit_sha`.
