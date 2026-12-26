# T-569 — 100% `ds:audit` UI Coverage (`app.mjs` / `app-helpers.mjs`) & `desktop/package-lock.json` Sync

- **Статус**: `done`
- **Ветка**: `task/T-569-ds-audit-100pct-and-desktop-lock`
- **Цель**: Закрыть оставшиеся 2 `P2`-находки (`AUD-0003`/`AUD-0004`): синхронизировать `engines.node` в `desktop/package-lock.json` (`>=20.0.0` → `>=22.13.0`), убрать все `innerHTML` (через `mountTrustedHtml` на `DOMParser` + `replaceChildren`) и все 9 системных эмодзи из `control-center/src/ui/app.mjs` и `app-helpers.mjs`, и включить оба файла в `scripts["ds:audit"]` (100% покрытие `control-center/src/ui/`).

## Зона файлов

- `tasks/T-569-ds-audit-100pct-and-desktop-lock.md`
- `tasks/INDEX.md`
- `desktop/package-lock.json`
- `control-center/package.json`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/app-helpers.mjs`
- `control-center/src/ui/views/todo-view.mjs`
- `control-center/test/control-center.test.mjs`

## Критерии приёмки

- [ ] `desktop/package-lock.json` синхронизирован с `desktop/package.json` (`engines.node: ">=22.13.0"`).
- [ ] Ноль `innerHTML` и ноль системных эмодзи в `app.mjs` и `app-helpers.mjs` (иконки навигации через `dfIcon`).
- [ ] `scripts["ds:audit"]` включает `src/ui/app.mjs` и `src/ui/app-helpers.mjs` и проходит с вердиктом **`10.0/10 [PREMIUM] (blockers: 0)`**.
- [ ] `ds:check`, `build`, `npm test`, `verify-layer-boundaries`, `verify-no-shelfware --mode block`, Codex cross-review, pre-push и Hosted CI зелёные.
