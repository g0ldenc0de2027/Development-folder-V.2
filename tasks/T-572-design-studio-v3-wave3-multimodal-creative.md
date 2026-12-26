# T-572 — DF Design Studio v3.0 Wave 3: Photo Prompt-as-Code, Logo/SVG Craft & Social/App Store/Deck Factory

- **Статус**: `done`
- **Ветка**: `task/T-572-design-studio-v3-wave3-multimodal-creative`
- **Цель**: Реализовать 100% clean-room мультимодальный слой `DF Design Studio v3.0` (Волна 3): генератор спецификаций `Photo & Image Direction Engine` (Prompt-as-Code YAML + payloads для Nano Banana, MiniMax `mmx`, OpenAI GPT-Image, Flux/fal и локального слота `ComfyUI`), аудитор `Logo & SVG Craft` (`16px` масштабирование, монохром, прищур, защита от XSS/внешних URL), фабрику `Social, App Store & Deck` (6 форматов, 8 парадигм каруселей, safe-zones Reels/YouTube, проверка швов панорам, контраст CTA, анти-слоп тексты), безопасный экспорт артефактов и UI-секцию под `ds:audit 10.0/10`.

## Зона файлов

- `tasks/T-572-design-studio-v3-wave3-multimodal-creative.md`
- `tasks/INDEX.md`
- `control-center/design-system/creative-studio-logic.mjs`
- `control-center/design-system/creative-studio-runner.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/ui/views/design-studio-v3-creative.mjs`
- `control-center/src/ui/views/design-studio-v3-tab.mjs`
- `control-center/src/ui/views/app-click-misc.mjs`
- `control-center/package.json`
- `control-center/test/design-studio-v3-wave3.test.mjs`

## Критерии приёмки

- [x] `creative-studio-logic.mjs` проходит `verify-layer-boundaries.mjs` (pure L1a, 0 находок).
- [x] `compilePhotoPromptSpec` выдаёт валидный YAML и безопасные `argv`-payloads для 5 провайдеров (вкл. `comfyui-local`).
- [x] `auditLogoSvgCraft` декодирует entities, проверяет allowlist тегов SVG, блокирует XSS/внешние/относительные URL, ловит тонкие штрихи для `16px`, лишнюю сложность и нарушение монохрома.
- [x] `buildSocialSlidePack` проверяет safe-zones (вкл. нечисловые/отрицательные box), швы панорам, контраст CTA, лимиты слов/слайдов и AI-штампы.
- [x] Все 7 замечаний Codex cross-review (`4 P1 + 3 P2`) исправлены с регрессионными проверками; `ds:audit` (`10.0/10 [PREMIUM]`, `44/44` UI-файлов) и `NO-SHELFWARE` зелёные.
