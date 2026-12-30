# T-596 — Wire Waves A–D, Linear/Raycast UI Craft, Desktop Parity & Handoff Immunity

Статус: in_progress

## Цель
Подключить все модули волн A–D в живой контур `getSummary()`, убрать фейковые `typeof === 'function'` проверки готовности, внедрить UI/UX-улучшения P0/P1 (a11y, клавиатура, модалки, toast-stack, capability gating, таймауты), обеспечить паритет Desktop lite-readers, зафиксировать антирегрессионный чеклист в `docs/handoff.md` и добавить Semantic Shelfware Gate.

## Зона файлов
- `control-center/package.json`
- `control-center/src/core/anti-theatre-evals.mjs`
- `control-center/src/core/wave-b-evals-transcript.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/modules/knowledge-base.mjs`
- `control-center/src/modules/pr-release-gate.mjs`
- `control-center/src/modules/queue-workbenches.mjs`
- `control-center/src/modules/spec-gate-security.mjs`
- `control-center/src/modules/usage-economics.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/template.html`
- `control-center/src/ui/transport.mjs`
- `control-center/test/t596-wave-wiring-ui-desktop.test.mjs`
- `desktop/src/lite-readers.mjs`
- `desktop/src/main.mjs`
- `desktop/test/desktop.test.mjs`
- `docs/handoff.md`
- `tasks/T-596-wire-waves-ad-ui-craft-desktop-parity.md`

## Приёмка
- Все 6 модулей волн A–D вызывают живые функции из `getSummary()`, и `transcriptReady` проверяет реально инициализированный ledger.
- `ds:check && ds:audit` → `10.0/10 PREMIUM`, `0` блокеров, `0` находок; `control-center` `npm run build && npm test` и `desktop npm test` зелёные.
- Semantic Shelfware Gate в `control-center/test/t596-wave-wiring-ui-desktop.test.mjs` проходит.
- `docs/handoff.md` содержит раздел «Антирегрессионный иммунитет (уроки A3 2026-12-30)».
