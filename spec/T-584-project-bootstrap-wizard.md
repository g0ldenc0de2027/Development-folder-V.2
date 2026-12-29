# T-584 — Профессиональный Мастер создания проекта (Project Bootstrap Wizard)

- **Статус:** accepted-for-dev
- **Профиль:** Standard
- **Архетип Design Studio:** `industrial-precision` (`control-center/design-system/specs/project-bootstrap-wizard.dna.v1.json`)
- **UI Spec:** `control-center/design-system/specs/project-bootstrap-wizard.uispec.v1.json` (7/7 проверок, 0 блокеров, 0 предупреждений)

## Функциональные требования

- **FR-001 [P0] Пошаговый мастер (6 шагов) и режим «Все поля сразу»:** Интерфейс поддерживает 6 логических шагов (`folder`, `interview`, `stack`, `design`, `blueprint`, `launch`) с интерактивным степпером, сохранением всех `cp-*` полей в DOM через `hidden`, а также переключением в режим показа всех шагов одновременно (`wizardViewMode: 'wizard' | 'all'`).
- **FR-002 [P0] Режимы папки и Preflight-проверка окружения:** Поддерживаются два сценария: создание новой папки внутри родительской (`create_in_parent`) и разворачивание проекта в уже созданной папке (`use_existing_folder`, с безопасным `adoptExisting`-флагом для непустой папки). Preflight проверяет существование пути, пустоту, маркеры репозитория, облачные папки (OneDrive/Dropbox/etc.), UNC, длину пути (> 180), symlink/junction, Windows `Low Mandatory Level` (`icacls`) без обхода ACL и наличие локальных CLI-инструментов (`git`, `pwsh`, `node`, `pnpm`, `uv`, `python`, `go`, `cargo`, `dotnet`, `docker`, `ffmpeg`).
- **FR-003 [P0] DisplayTitle и строгий ASCII slug:** Пользователь вводит читаемое название на любом языке (`DisplayTitle`), а машинное имя папки/CI (`slug`) автоматически транслитерируется в строчный ASCII по канону `^[a-z][a-z0-9-]{1,48}$` (паритет с `ProjectFactory.psm1` и `FactoryCi.ps1`). Для `preset: 'empty'` сохраняется обратная совместимость с существующими тестами.
- **FR-004 [P0] Адаптивное интервью (Lite / Standard / Full):** 8 высокосигнальных вопросов (`B01`–`B12`), автоматическое определение уже упомянутых в брифе ответов, режим `Lite` (0 обязательных вопросов, допущения по умолчанию) и применение рекомендованных вариантов в один клик.
- **FR-005 [P0] Советник стека, рисков и Design Studio DNA:** Автоматический подбор профилей из 9 профилей DF, `tier` (`C1`–`C3`), `riskFloor` (`Lite`/`Standard`/`Full`, включая жёсткие эскалации ПДн/152-ФЗ, платежей и автономного ИИ), предупреждения по локальному toolchain (в т.ч. умная заметка про `uv` при отсутствии `python` на PATH), а также синтез 3 уникальных `design.dna.v1` концептов (`design_synthesize`, `max_similarity: 0`) и `design.uispec.v1`.
- **FR-006 [P0] Автогенерация стартового пакета и самопроверка:** При создании проекта атомарно формируются `.df-design-dna.json`, `design/design-dna.json`, `design/design-uispec.json`, `design/design-brief.json`, `design/ux-states.json`, `.df-project-meta.json`, `spec/BRIEF.md`, а при включённом `wizardSpecPack` — `spec/SPEC.md` (валидируемый `lintSpecMarkdown`, `gateEligible: true`, `score >= 90`), `spec/acceptance/01-core-journey.feature`, `.df-spec-studio.json`, `docs/adr/0001-stack-selection.md`, `tasks/INDEX.md`, `tasks/T-001..T-003` и редактированный от секретов `intake/wizard-manifest.v1.json`.
- **FR-007 [P0] Светофор готовности (Readiness Gate) и Dry-Run дерево файлов:** Перед записью пользователь видит агрегированный статус `ready | warn | blocked`, балл `0..100%`, список блокеров/предупреждений и сгруппированный предпросмотр дерева создаваемых файлов.
- **FR-008 [P1] Сохранение/возобновление черновика и приватность:** Поддерживаются `wizard_draft_save`, `wizard_draft_load`, `wizard_draft_clear` с обязательным редактированием секретов (`redactSecrets`) и явным предупреждением о режиме `strict-local-only`.

## Нефункциональные требования

- **NFR-001:** Чистая доменная логика выделена в `control-center/src/core/project-wizard-logic.mjs` и зарегистрирована в `config/pure-l1a-manifest.json` (`verify-layer-boundaries.mjs` и `--canary-permission` → `PASS`).
- **NFR-002:** Полный паритет Default-Deny политики авторизации между `workspace-picker.mjs` и `control-center/src/core/tool-auth-policy.mjs`.
- **NFR-003:** Ноль dead UI actions и ноль shelfware (`verify-no-shelfware.mjs` с порогом `0`).
- **NFR-004:** Оформление UI строго на токенах `--df-*`, логических CSS-свойствах, иконках `df-stroke-24` без inline `style=` и эмодзи (`ds:check` и `ds:audit` → `10.0/10 [PREMIUM]`).
- **NFR-005:** Все файлы сохраняются в UTF-8 с окончаниями строк `LF` и завершающим `\n`.
