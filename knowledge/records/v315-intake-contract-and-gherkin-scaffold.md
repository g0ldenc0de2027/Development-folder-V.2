# Уроки Studio OS V3.15: аудит Intake, OpenAPI RFC 9457 и генератор тестов из Gherkin

- **Идентификатор:** v315-intake-contract-and-gherkin-scaffold
- **Тип:** reference
- **Статус:** accepted
- **Дата:** 2026-12-04
- **Источник:** `release:1.0.0-v3.15` (`T-230`, PR #217)

## 1. Детерминированное закрытие этапов `A`, `B`, `E`, `H`, `I`

Релиз `1.0.0-v3.15` закрыл оставшиеся ручные зазоры карты жизненного цикла `A→M` через три воспроизводимых механизма без внешних бинарных зависимостей:

1. **Контур Discovery & Intake (`Invoke-DfIntakeAudit` / `df gate -Intake` / MCP `intake_audit`):**
   - проверяет разделение таблиц **Факт (цитата + таймкод) / Интерпретация / Догадка (`ASM-`)** в `intake/protocol.md` (шаблонные строки `...`/`TBD` блокируются);
   - отслеживает прохождение 12 категорий галереи ловушек (`B01–B12`) и блокирует переход к `G4` при наличии открытых `BLOCKER`-вопросов в `intake/questions.md`;
   - гарантирует наличие `owner` и `verify_by` у каждого `ASM-NNN` и проверяет заполненность доменного глоссария `spec/glossary.md` для профиля `Full`.
2. **Валидатор API-контрактов OpenAPI + RFC 9457 (`Invoke-DfContractAudit` / `df gate -Contract` / MCP `contract_audit`):**
   - проверяет версию `openapi: 3.0.x/3.1.x/3.2.x`, метаданные `info`, непустые `paths` и HTTP-операции, наличие `application/problem+json` и обязательных полей схемы `ProblemDetails` (`type`, `title`, `status`);
   - разрешает все внутренние ссылки `#/components/<section>/<name>` (с поддержкой произвольных отступов YAML) и блокирует зашитые токены/приватные ключи без установки сторонних YAML-парсеров.
3. **Генератор тестов из Gherkin (`New-DfGherkinTestScaffold` / `df spec scaffold-tests` / MCP `spec_scaffold_tests_preview`):**
   - компилирует `spec/acceptance/*.feature` в стартовые файлы тестов для `ts-web`, `go-service` и `py-api` с сохранением тэгов `@FR-XXX` и шагов `Given/When/Then`;
   - использует **Oracle-безопасные** падающие `TODO`-утверждения (`assert.fail`, `t.Fatalf`, `pytest.fail`) вместо `skip` или константных тавтологий, благодаря чему сгенерированный каркас с нулём ошибок проходит `df gate -Oracle -Strict`, но не даёт ложного зелёного статуса до реальной реализации;
   - по умолчанию не перезаписывает существующие тест-файлы без флага `-Force`.

## 2. Полный GitHub/C4-каркас и портативная автоматизация PowerShell

- **Шаблоны репозитория в `ProjectFactory.psm1`:** единый скаффолдинг `df new` сразу формирует `.github/PULL_REQUEST_TEMPLATE.md` (DoD-чеклист), `.github/ISSUE_TEMPLATE/{feature,bug,change-request}.md`, `CONTRIBUTING.md`, `SECURITY.md`, `intake/questions.md`, `spec/glossary.md` и (`Full`) Mermaid C4 Context/Container диаграммы в `docs/arch/c4.md`.
- **Кавычки в Mermaid-строках PowerShell:** при генерации Mermaid-диаграмм внутри double-quoted строк PowerShell следует использовать backtick `` `" `` вместо `\"`, а также проверять `tests/` на LF UTF-8 без BOM и актуальные счётчики команд CLI (`16`) и MCP-инструментов (`30`).
