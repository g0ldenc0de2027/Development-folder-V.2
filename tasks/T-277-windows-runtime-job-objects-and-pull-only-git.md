# T-277 — Windows Process Runtime (Job Objects, ConPTY, Reparse Guard), Pull-Only Git и Anti-MALFEX

Статус: done

## Цель

Исключить утечки дочерних процессов, блокировки файлов Windows (`WinError 32`), pipe deadlocks, побеги из `write_set` через симлинки/junction и обход локальных `.git/hooks` в параллельном рое за счёт Win32 Process Runtime и Pull-Only топологии Git.

## Ключевые механизмы и доноры

- **Pull-Only Worker Topology & Commit-Trailer Fencing (`Qoder v2.0`, `gastownhall/gastown`):** worktree воркеров создаются с `0 remotes` и без Git-учётных данных; оркестратор сам делает `git fetch` в своё адресное пространство и проверяет `git diff --name-only base..head` против `write_set` и `deny_set`. Трейлеры `Task-Id` и `Lease-Epoch` переживают `rebase`, а таблица `settlement (task_id UNIQUE)` + `merge --ff-only` блокируют зомби-коммиты и двойное слияние.
- **Win32 Job Objects & Stream-Drain (`Gemini-4-Hydrogen`, `BloopAI/vibe-kanban`):** привязка каждого запуска CLI к `Job Object (KILL_ON_JOB_CLOSE)`, передача параметров строго массивом `argv` (`shell: false`), промпт через stdin/файл, редирект `stdout/stderr` в файлы/ConPTY с явным закрытием хендлов до убийства процесса и подавление фоновых демонов (MSBuild/Gradle/Cargo).
- **Path-Escape & Reparse Guard:** короткий ASCII-путь для параллельных worktree с `core.longpaths=true` и `core.symlinks=false`; проверка каждого пути перед чтением/записью по реальному дескриптору (`GetFinalPathNameByHandleW` / `lstat` reparse-check против `mklink /J`), `NoDefaultCurrentDirectoryInExePath=1` и retry с backoff для Defender-блокировок.
- **Anti-Trust-Handoff & Anti-MALFEX (`ZCode GLM-5.3`, `Manus R3`):** по умолчанию `deny_set` блокирует правки в конфигах IDE/агентов, CI и правилах; сторонние `.md` файлы маркируются как `DATA`; фоновым воркерам выдаётся профиль `AGENTS-HEADLESS.md`.
- **Защита Named Pipes и CWD-локов против `CVE-2026-59726 RufRoot` (`Gemini-4-Hydrogen §3.3`):** служебный канал Control Plane слушает только Windows `Named Pipes` с DACL на User SID (`DENY` Low Integrity / AppContainer) и проверкой PID клиента ядром через `GetNamedPipeClientProcessId()`; проверка `DANGEROUS_TOOLS` в ядре `executeTool()`, а CWD-блокировки удаления worktree диагностируются через `NtQuerySystemInformation(SystemHandleInformation)` (исправляя слепоту `RmGetList`).
- **Fail-Closed уровни прав `P0..P3`, урок `GitLab Duo setup_script` и запрет `.claude/` (`GitHub Copilot 2026-11-18`, `BerriAI/litellm::no-claude-directory.yml`):** непроверенный раннер принудительно деградирует до `P0` read-only без обходного API; строгий запрет запускать `setup_script`/`after_create` до активации песочницы и запрет тихого отката в unsandboxed-режим при недоступности sandbox; блокер на коммит файлов локальных конфигов ИИ (`.claude/` и др.) в Git.

## Зона файлов

- `orchestrator/src/runtime/job-object.mjs`
- `orchestrator/src/runtime/process-runner.mjs`
- `orchestrator/src/runtime/path-guard.mjs`
- `orchestrator/src/runtime/pull-git.mjs`
- `orchestrator/src/runtime/malfex-guard.mjs`
- `config/AGENTS-HEADLESS.md`
- `orchestrator/test/windows-runtime-and-git.test.mjs`
- `CHANGELOG.md`
- `tasks/INDEX.md`
- `tasks/T-277-windows-runtime-job-objects-and-pull-only-git.md`

## Приёмка

- 8/8 Red-Team тестов пройдены: побег за `write_set`, правка `deny_set`, `mklink /J` junction escape, обход `.git/hooks`, подмена инструкций `MALFEX`, зависание дочернего дерева процессов и блокировка удаления worktree (`WinError 32`).
- Воркеры физически не имеют remote URL и прав на `git push`; попытка интеграции со старым `Lease-Epoch` трейлером отклоняется и логируется как fencing-инцидент.
