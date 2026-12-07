# T-283 — Жёсткая изоляция Phase B2 (df_worker / Docker), 4-актная сдача и Conformance-сьют ORCH-01..28

Статус: done

## Цель

Реализовать строгую OS-границу безопасности для NDA-проектов (`C2/C3`) и ограниченной автономности (`A3`), формализовать 4-актное разделение клиентской приёмки и доказать отказоустойчивость всей системы прохождением 28-тестового сьюта инъекции сбоев `ORCH-01..28`.

## Ключевые механизмы и доноры

- **Phase B2 Hard OS Isolation (`DeepSeek v1.0`, `Qoder v2.0`, `ZCode GLM-5.3`, `Gemini-4-Hydrogen §1.2, §4.1`):** выделенный неадминистративный пользователь Windows `df_worker` с NTFS `DENY` на Control Plane, DPAPI, `.env` и БД владельца + per-user Windows Firewall allowlist, **ИЛИ** контейнерный профиль Docker (`docker sbx` WHP microVM / `WSL2-locked` с `interop=false, automount=false`, `network=none`/proxy) и поддержка уровней песочницы `T0–T3`. Взаимодействие с хостом строго по ACL Named Pipe.
- **Delegation Contract & Ночной A3:** подписанный владельцем контракт с числовыми границами (`write_set`, `$`-лимит, wall-clock, `max_revisions`, откат и kill switch); ночной A3 разрешён только для внутренних `C1`-задач с утренним `Exception Digest`.
- **Four-Way Split Client Contour & Installed Artifact `smoke-verify` (`DeepSeek v1.0`, `Copilot R3`, `Gemini-4-Hydrogen S8`, `github/spec-kit`):** программное разделение статусов и артефактов `TASK_ACCEPTED != MERGED/RELEASED != DELIVERED (handover) != CUSTOMER_ACCEPTED` (подписанный акт приёмки; запрет автоприёмки по таймеру) поверх полного потока `Brief -> SOW/ChangeOrder -> Requirements -> UAT -> Handoff`, плюс обязательный `smoke-verify` установленного пакета с проверкой `testedArtifactSha256 == artifacts[].sha256` и явным разделом «Честные ограничения и остаточные риски».
- **28-Test Conformance & Replay-Without-Effects Suite (`ORCH-01..28`, `Manus R3`, `WorkBuddy ORCHESTRA v3.0`, `omnigent`, `openai/symphony`):** единый прогон на синтетических стендах до допуска в автономию: восстановление из snapshot+log с отключёнными адаптерами (`0` новых внешних вызовов), 10x ределивери, stale freeze-and-wake, 5 Chaos-тестов, 8–10 Attack/MALFEX-тестов и проверка canary-утечек; добавляются формальный документ модели угроз (`threat_model.md`), автоматические CI-проверки `exfil-scan` / `lint-workflow-misuse` по образцу `omnigent`, а также очистка терминальных worktrees при старте (`Symphony §8.6`) и 7-областная матрица conformance (`Symphony §17`).
- **Fail-Closed P0..P3 / Anti-TOCTOU тесты и 50-задачный эталонный бенчмарк (`GitHub Copilot 2026-11-18`, `microsoft/agent-framework`, `SWE-bench/SWE-bench`):** обязательные проверки запрета тихого отката в unsandboxed-режим при недоступности sandbox (урок `GitLab Duo setup_script`), anti-TOCTOU перехвата переименования workflow/превышения 3000 файлов в PR, а также закреплённый 50-задачный регрессионный бенчмарк по целевым стекам (`>= 80%` на базовом профиле, `0` критических seeded-дефектов, `100/100` по тестам дедупликации и stale-fencing).

## Зона файлов

- `orchestrator/src/isolation/worker-principal.mjs`
- `orchestrator/src/isolation/delegation-contract.mjs`
- `scripts/lib/ProjectHandover.psm1`
- `scripts/setup-worker-isolation.ps1`
- `orchestrator/test/orch-conformance-28.test.mjs`
- `tests/orch-isolation-and-delivery.ps1`
- `tasks/T-283-hard-isolation-b2-client-contour-and-orch-conformance.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- Набор `ORCH-01..28` проходит на 100%, включая Replay-Without-Effects (`0` повторных внешних мутаций) и отказ доступа процесса из контура B2 к файлам DPAPI/SQLite/bare-repo владельца.
- `df handover` и `ARBITER` строго различают 4 акта приёмки; необратимые действия (`push main`, `release`, `client egress`) без подписи владельца заблокированы.
