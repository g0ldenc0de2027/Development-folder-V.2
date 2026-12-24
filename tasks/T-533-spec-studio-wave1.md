# T-533 — Spec Studio Wave 1: 6 boosters ON/OFF, Lite/Standard flow, Spec Linter v2 & Baseline Lock

Статус: done

## Цель

Реализовать **Spec Studio Wave 1** внутри DF Control Center (0 внешних зависимостей) с 3 пресетами (`Быстрый / Lite`, `Рабочий / Standard`, `Полная программа`), 6 независимыми переключателями усилений (`ВКЛ/ВЫКЛ`), карантином находок `TAMAS`, `Spec Linter v2`, однонаправленным жизненным циклом `SPEC.md → spec-ir.v1.json → G4 Baseline Lock → CR-NNN → STALE` и 4 паттернами, заимствованными у MIT-донора `cloudspannerecosystem/spannercg`:
- MCP recoverable guidance (`ok: false, recoverable: true` без ложного `isError: true`);
- честная детекция динамических границ (`dynamic-boundaries`) без ложных срабатываний в комментариях и code fences;
- проверка `git worktree` mismatch (с изоляцией `cleanGitEnv()`);
- eval-набор эталонных проверок качества ТЗ (`spec-studio-eval.test.mjs`).

## Зона файлов

- `config/pure-l1a-manifest.json`
- `tasks/INDEX.md`
- `tasks/T-533-spec-studio-wave1.md`
- `control-center/package.json`
- `control-center/design-system/dual-mode.uispec.json`
- `control-center/src/core/spec-studio-catalog.mjs`
- `control-center/src/core/spec-studio-engine.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/modules/spec-studio.mjs`
- `control-center/src/server/mcp-server.mjs`
- `control-center/src/ui/app.mjs`
- `control-center/src/ui/command-palette.mjs`
- `control-center/src/ui/styles.css`
- `control-center/src/ui/views/app-click-handler.mjs`
- `control-center/src/ui/views/create-project-view.mjs`
- `control-center/src/ui/views/dual-mode-click-actions.mjs`
- `control-center/src/ui/views/fleet-limit-alerts.mjs`
- `control-center/src/ui/views/minimal-mode-view.mjs`
- `control-center/src/ui/views/spec-studio-view.mjs`
- `control-center/test/cross-ide-handoff.test.mjs`
- `control-center/test/design-system.test.mjs`
- `control-center/test/spec-studio.test.mjs`
- `control-center/test/spec-studio-eval.test.mjs`

## Приёмка

- 3 пресета + 6 ON/OFF усилений + live-оценка времени/токенов/квот + выбор ИИ-специалистов доступны в обоих режимах UI (`Минимальный` и `Расширенный`), из `Создать проект` и `Ctrl+K`.
- Карантин `TAMAS` помечает внешние находки `untrusted: true` и `injectionSuspected`, допускает явный перенос (`+ В требования`, `+ В Out-of-Scope`, `+ В ASM`, `Скрыть`).
- `Risk Engine` автоматически повышает профиль (`152-ФЗ`/платежи → `Full`), блокирует понижение и запрещает `N/A` на `R-01` и `SEC-00`.
- `Spec Linter v2` корректно работает с кириллическими и латинскими границами слов (`\p{L}`), `G4` блокируется при `BLOCKER/ERROR`, `CR-NNN` переводит затронутые узлы в `STALE`.
- `MCP` возвращает recoverable guidance без `isError: true`, а ошибки пути/traversal завершаются строгим исключением.
- `ds:audit` = `10.0/10 [PREMIUM] (blockers: 0)`, все тесты (`spec-studio.test.mjs`, `spec-studio-eval.test.mjs` и общий набор `control-center`) зелёные, LOC всех файлов `<= 1500`.
