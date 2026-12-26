# T-571 — DF Design Studio v3.0 Wave 2: Live Chrome/Edge CDP Visual Gate v2 & Blind Cross-AI Finish Reviewer

- **Статус**: `done`
- **Ветка**: `task/T-571-design-studio-v3-wave2-cdp-visual-gate`
- **Цель**: Реализовать 100% clean-room `Visual Gate v2` поверх локального Chrome/Edge по CDP (встроенный `WebSocket` Node 24, ноль Playwright): матрица 3/8 ширин, 25%-тест иерархии первого экрана, `Hero-First Cold Review`, объективная проекция на `CRAFT_CHECKLIST_14` (без фейковых `pass` на эстетике), слепой кросс-ИИ `finish-reviewer` / `motion-reviewer` через существующий `runFleetPrompt`, защита от SSRF (строго loopback + `--host-resolver-rules`), `authenticated-write` на запуск браузера/CLI и интеграция в вкладку «Студия v3 (6 форматов)».

## Зона файлов

- `tasks/T-571-design-studio-v3-wave2-cdp-visual-gate.md`
- `tasks/INDEX.md`
- `control-center/design-system/visual-gate-v2-logic.mjs`
- `control-center/design-system/cdp-visual-gate.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/ui/views/design-studio-v3-tab.mjs`
- `control-center/src/ui/views/app-click-misc.mjs`
- `control-center/package.json`
- `control-center/test/design-studio-v3-wave2.test.mjs`

## Критерии приёмки

- [x] `visual-gate-v2-logic.mjs` проходит `verify-layer-boundaries.mjs` (pure L1a, 0 находок).
- [x] `validateLoopbackTargetUrl` + `--host-resolver-rules` блокируют внешние домены, `file:`, `javascript:`, credentials и приватные IP; CSP запрещает скрипты и `form-action`.
- [x] Живой headless Chrome/Edge CDP E2E-тест на этой машине проходит на чистой фикстуре (`PASS`) и ловит дефекты на слоп/overflow-фикстуре (`FAIL`).
- [x] `get_visual_gate_v2_status` классифицирован как `public-read`, а `run_visual_gate_v2` и `run_blind_finish_review` защищены `_appToken` (`authenticated-write`).
- [x] Все 8 замечаний Codex cross-review (`4 P1 + 4 P2`) исправлены с регрессионными проверками; `ds:check`, `ds:audit` (`10.0/10 [PREMIUM]`, 0 блокеров), `build`, `verify-no-shelfware.mjs --mode block` зелёные.
