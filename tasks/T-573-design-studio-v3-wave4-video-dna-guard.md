# T-573 — DF Design Studio v3.0 Wave 4: Video & Shotcraft Engine & Cross-Modal Visual DNA Guard

- **Статус**: `done`
- **Ветка**: `task/T-573-design-studio-v3-wave4-video-dna-guard`
- **Цель**: Реализовать финальную Волну 4 `DF Design Studio v3.0` (100% clean-room): `Video & Shotcraft Engine` (`motion-dna.json`, 10 рецептов шотов, beat-sync таймлайн, SRT-субтитры, безопасные `argv`-адаптеры FFmpeg/Remotion/MiniMax + облачные и локальные слоты видео-провайдеров, честный Video QA `-14 LUFS`/safe-zones/WCAG 2.3.1), безопасный runner/ffprobe-инспектор/атомарный экспортёр, кросс-модальный `Visual DNA Guard` по всем 6 форматам (`website`, `software`, `photo`, `video`, `graphics`, `social`) и UI-секции под `ds:audit 10.0/10`.

## Зона файлов

- `tasks/T-573-design-studio-v3-wave4-video-dna-guard.md`
- `tasks/INDEX.md`
- `control-center/design-system/video-shotcraft-logic.mjs`
- `control-center/design-system/video-shotcraft-runner.mjs`
- `control-center/src/modules/design-system.mjs`
- `control-center/src/core/tool-auth-policy.mjs`
- `control-center/src/ui/views/design-studio-v3-video.mjs`
- `control-center/src/ui/views/design-studio-v3-tab.mjs`
- `control-center/src/ui/views/app-click-misc.mjs`
- `control-center/package.json`
- `control-center/test/design-studio-v3-wave4.test.mjs`

## Критерии приёмки

- [x] `video-shotcraft-logic.mjs` проходит `verify-layer-boundaries.mjs` (pure L1a, 0 находок).
- [x] `compileVideoShotPlan` строит `motion-dna.json`, beat-sync таймлайн, SRT-субтитры и безопасные `argv`-payloads для 7 видео-провайдеров.
- [x] `validateVideoShotPlan` проверяет Reels safe-zones, flash `<0.35s`, `-14 LUFS` / `-1.0 dBTP`, black/frozen кадры, `reduced_motion_fallback`, SRT-пересечения и честно возвращает `needs_media_probe` без замера.
- [x] `auditCrossModalVisualDna` ловит дрейф акцента/полярности, регресс контраста, смену шрифта, `scrollStory` в `software`, фото-слоп и провал лого-аудита на всех 6 форматах.
- [x] Все 16 замечаний Codex cross-review (`7 P1 + 9 P2`) исправлены с регрессионными проверками; `527/527` тестов PASS, `ds:audit 10.0/10 [PREMIUM]` (`45/45` UI-файлов), `NO-SHELFWARE` PASS (`318/318`).
