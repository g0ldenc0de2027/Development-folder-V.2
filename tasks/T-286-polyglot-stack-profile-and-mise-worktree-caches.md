# T-286 — Полиглот-фабрика стеков (stack-profile.v1.json), mise.exe и worktree-безопасные общие CAS-кэши

Статус: done

## Цель

Исключить дублирование гигабайтов зависимостей и взаимные блокировки компиляторов между параллельными worktrees: ввести декларативный контракт `stack-profile.v1.json` поверх портативного `mise.exe` для всех 9 поддерживаемых стеков с раздельными CAS-кэшами, подавлением фоновых демонов и матричной проверкой совместимости.

## Ключевые механизмы и доноры

- **Единый полиглот-менеджер (`jdx/mise`, `Gemini-4-Hydrogen §5`):** отказ от «зоопарка» глобальных установок на хосте в пользу портативного `mise.exe` и контракта `stack-profile.v1.json` (секции `detect`, `mise_tools`, `windows_host_reqs`, `cache_strategy`, `daemon_kill_env`, `egress_allowlist`, `gates L0–L2`, `package`).
- **Разделение кэшей (Worktree-Safe CAS vs Per-Worktree Target):** общие read-only/hardlink хранилища (`UV_CACHE_DIR`, `PNPM_STORE_DIR`, `CARGO_HOME`, `SCCACHE_DIR`, `GOMODCACHE`, `NUGET_PACKAGES`, `GRADLE_USER_HOME`, `PUB_CACHE`) выносятся за пределы worktree; изменяемые каталоги сборки (`CARGO_TARGET_DIR`, `.venv`, `obj/`, `bin/`, `build/`) остаются изолированными на каждый worktree.
- **9-стековая матрица подавления демонов на Windows:** `PYTHONDONTWRITEBYTECODE=1`, запрет `--watch`, `CARGO_INCREMENTAL=0`, `GOWORK=off`, `MSBuild /nr:false -p:UseSharedCompilation=false`, `GRADLE_OPTS=-Dorg.gradle.daemon=false`, Android `--no-daemon`, изолированный `vcvars64` и пометка iOS-сборки как `BLOCKED_ON_WINDOWS`.
- **Матричная проверка совместимости (`Правило 8`):** перед запуском волны проверяется соответствие фактического тулчейна (`effective toolchain`) файлам `mise.toml` и lockfiles; незаявленный стек всегда возвращает `NOT_COVERED` (никогда `PASS`).

## Зона файлов

- `config/stack-profiles/stack-profile.v1.schema.json`
- `config/project-profiles.json`
- `scripts/lib/ProjectFactory.psm1`
- `orchestrator/src/runtime/stack-provisioner.mjs`
- `orchestrator/test/stack-provisioner.test.mjs`
- `tasks/T-286-polyglot-stack-profile-and-mise-worktree-caches.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- Два параллельных worktree на `rust-tauri`, `dotnet-api` и `py-api` собираются одновременно с использованием общего CAS-кэша и без конфликтов `CARGO_TARGET_DIR` или зависших демонов `MSBuild`/`Gradle`.
- Попытка запустить проект с незадекларированным стеком возвращает `NOT_COVERED` до создания worktree.
- Попытка удаления worktree сразу после завершения тестов проходит без `WinError 32` / блокировки файлов демонами.
