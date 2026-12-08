# T-284 — Десктопная сборка и Windows .exe инсталлятор DF Control Center + ARBITER

Статус: done

## Цель

Упаковать `DF Control Center` и локальное ядро `ARBITER` в нативное устанавливаемое Windows-приложение (`.exe` инсталлятор / дистрибутив), чтобы запуск, обновление и работа всей панели и оркестратора выполнялись двойным кликом без ручной сборки из репозитория.

## Ключевые механизмы и доноры

- **Desktop Shell, 3-Runtime Boundary & Network Safety (`DeepSeek v1.0 §4.14`, `codewhale-hq/Codewhale`, `OrchestratorInc/agent-orchestrator::CONTEXT.md`, `iOfficeAI/AionUi::docs/architecture/overview.md`):** лёгкая обёртка десктопного приложения (`Tauri 2` или упакованный Node 24/WebView2-лаунчер — фиксируется по ADR после проверки размера и скорости старта) с привязкой к 127.0.0.1 + per-launch токеном авторизации; жёсткая 3-рантаймовая изоляция (слой `Renderer` не имеет доступа к Node.js/OS API — все вызовы ОС идут строго через типизированные `contextBridge`-модули и отдельный backend-процесс); любой будущий opt-in удалённый/LAN listener работает с per-source lockout и **никогда** не открывает маршруты остановки/управления демоном (`shutdown/lifecycle`).
- **Standalone Data Root & SQLite WAL Safety:** хранение пользовательских конфигураций, логов и `runtime.sqlite` строго в локальной директории NTFS (вне OneDrive/облачной синхронизации), переиспользуемое при обновлениях инсталлятора.
- **Build, Verify & Signing Integration (`StudioSigning.psm1`):** детерминированная сборка дистрибутива, проверка контрольных сумм SHA-256 и манифеста, отказ от неучтённых внешних загрузок в runtime и clean-room сценарий «установка -> запуск -> работа -> удаление» на чистой среде Windows.

## Зона файлов

- `desktop/.npmrc`
- `desktop/package.json`
- `desktop/package-lock.json`
- `desktop/src/main.mjs`
- `scripts/build-desktop-installer.ps1`
- `tests/desktop-installer-checks.ps1`
- `docs/studio-v3-guide.ru.md`
- `docs/studio-v3-guide.en.md`
- `tasks/T-284-desktop-exe-installer-packaging.md`
- `tasks/INDEX.md`
- `CHANGELOG.md`
- `docs/roadmap.md`

## Приёмка

- Скрипт сборки выпускает рабочий Windows `.exe` пакет с воспроизводимым `SHA-256` и clean-room проверкой запуска локального UI без ручного `npm ci` пользователем.
- Инсталлятор не нарушает `scripts/verify-push-size.ps1` (сами `.exe`-артефакты собираются в GitHub Releases / локальный выпуск и не коммитятся в Git-историю).
- Документация RU/EN обновлена с инструкцией установки и удаления десктопной версии.
