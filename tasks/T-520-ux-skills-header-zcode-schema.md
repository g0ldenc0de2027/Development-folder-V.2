# T-520 — UX fix for SKILLS and RULES / header ribbon, upstream ZCode credential store & design.dna.v1 18-archetype parity

Статус: done

## Зона файлов

- `contracts/design.dna.v1.schema.json`
- `control-center/scripts/zcode-cli.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/test/design-system.test.mjs`
- `control-center/test/operator-desk-wave2.test.mjs`
- `tasks/INDEX.md`
- `tasks/T-520-ux-skills-header-zcode-schema.md`

## Приёмка

- Sticky-шапка синхронизирует `--cc-top-chrome-h` для `.cc-sidebar`; `.cc-signal-ribbon` / `.signal-strip` не переносятся на 2–3 строки и не перекрывают контент.
- Прямой переход `SKILLS and RULES` доступен из верхнего меню, левого меню и `Ctrl+K`; переход по любой инженерной вкладке/группе сбрасывает `state.operatorMode = false`.
- `control-center/scripts/zcode-cli.mjs` включает `ensureCliCredentialStore(env)` (изолированное хранилище `~/.zcode-cli-data` с `0o600` секретом).
- `contracts/design.dna.v1.schema.json` синхронизирован со всеми 18 архетипами из `control-center/design-system/archetypes.json`.
- Добавлены регрессионные проверки; `app.mjs <= 1500 LOC`; сборка `dist/app.html` и все тесты проходят.
