# T-293 — Исправить установку esbuild до сборки UI в scripts/install-control-center.ps1

Статус: done

## Зона файлов

- `scripts/install-control-center.ps1`
- `tests/desktop-installer-checks.ps1`
- `tasks/T-293-fix-install-control-center-esbuild.md`
- `tasks/INDEX.md`

## Приёмка

- В `scripts/install-control-center.ps1` установка зависимостей из `package-lock.json` выполняется через `npm ci --no-fund --no-audit` (включая `devDependencies` / `esbuild`) до шагов `npm run build` и `npm test`, а очистка dev-пакетов выполняется после сборки и тестов через `npm prune --omit=dev --no-fund --no-audit`.
- Clean-room прогон `scripts/install-control-center.ps1 -Force` во временный каталог вне репозитория: `exit 0`, собрано `101` пакет -> собран `dist/app.html` (`1022397` байт) -> `npm test` `35/35 PASS` -> `esbuild` удалён на этапе `npm prune` (`ESBUILD_PRUNED=True`), runtime-пакет `zod` сохранён (`ZOD_EXISTS=True`), `node --check src/server/mcp-server.mjs` пройден.
- `tests/desktop-installer-checks.ps1` (с регрессионным тестом `T-293`) и `tests/quality-gate-regressions.ps1` — `PASS` (`exit 0`).
