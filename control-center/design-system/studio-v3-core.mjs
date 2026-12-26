/**
 * DF Design Studio v3.0 (Wave 1, T-570) — Pure L1a Art-Direction Core.
 * 100% clean-room original code. Zero IO, zero global/process/clock/randomness.
 * Allowed imports: `node:crypto` + pure sibling math (`./contrast-solver.mjs`).
 */
import crypto from 'node:crypto';
import { contrastRatio } from './color-math.mjs';
import { solveAccentForTheme } from './contrast-solver.mjs';

export const SCHEMA_DNA_V2 = 'design.dna.v2';

export const RULE_PRECEDENCE = Object.freeze([
  'safety',
  'accessibility',
  'platform',
  'brand_truth',
  'style',
  'preferences',
]);

export const SURFACE_MODES = Object.freeze([
  Object.freeze({
    id: 'persuade',
    title: 'Persuade (маркетинг и лендинги)',
    maxPrimaryCtaPerZone: 1,
    defaultDensity: 'spacious',
    motionCeiling: 'expressive',
    allowScrollStory: true,
    minSections: 8,
  }),
  Object.freeze({
    id: 'operate',
    title: 'Operate (приложения и дашборды)',
    maxPrimaryCtaPerZone: 1,
    defaultDensity: 'compact',
    motionCeiling: 'restrained',
    allowScrollStory: false,
    minSections: 0,
  }),
  Object.freeze({
    id: 'read',
    title: 'Read (документация и лонгриды)',
    maxPrimaryCtaPerZone: 1,
    defaultDensity: 'comfortable',
    motionCeiling: 'subtle',
    allowScrollStory: false,
    minSections: 0,
  }),
  Object.freeze({
    id: 'experience',
    title: 'Experience (портфолио, шоукейсы, видео)',
    maxPrimaryCtaPerZone: 1,
    defaultDensity: 'spacious',
    motionCeiling: 'cinematic',
    allowScrollStory: true,
    minSections: 6,
  }),
]);

export const STUDIO_MODALITIES = Object.freeze([
  Object.freeze({
    id: 'website',
    title: 'Сайты и лендинги',
    defaultSurfaceMode: 'persuade',
    aspects: Object.freeze(['1440x900', '768x1024', '390x844']),
    safeZones: Object.freeze({ desktop: 'gutter 4-8vw, max-width 1440px', mobile: 'margin 16px, single column' }),
    deliverables: Object.freeze(['HTML/CSS/JS', 'Design DNA v2', 'Hero-First Review', '8-width CDP Proof']),
  }),
  Object.freeze({
    id: 'software',
    title: 'Программы (Desktop/Web/Mobile)',
    defaultSurfaceMode: 'operate',
    aspects: Object.freeze(['1440x900', '1280x720', '390x844']),
    safeZones: Object.freeze({ touchTargetPx: 44, maxCardNesting: 2, requiredStates: 15 }),
    deliverables: Object.freeze(['UISpec v1', 'Token Pack (8 targets)', 'HIG/A11y Audit', 'State Coverage']),
  }),
  Object.freeze({
    id: 'photo',
    title: 'Фото и визуальная съёмка',
    defaultSurfaceMode: 'experience',
    aspects: Object.freeze(['3:2', '4:5', '16:9', '1:1']),
    safeZones: Object.freeze({ highlightClipMaxPct: 2, grainPctRange: Object.freeze([2, 4]) }),
    deliverables: Object.freeze(['Photo Bible (Prompt-as-Code)', 'Lighting & Optics Spec', 'Brand LUT Spec', 'Contact Sheet']),
  }),
  Object.freeze({
    id: 'video',
    title: 'Видео, Reels и моушн',
    defaultSurfaceMode: 'experience',
    aspects: Object.freeze(['16:9', '9:16', '1:1']),
    safeZones: Object.freeze({ reelsTopPx: 250, reelsBottomPx: 250, targetLoudnessLufs: -14, cutSecRange: Object.freeze([1.5, 2.5]) }),
    deliverables: Object.freeze(['Motion DNA', 'Shot Recipe Board', 'SRT Captions Spec', 'Beat-Sync Timeline']),
  }),
  Object.freeze({
    id: 'graphics',
    title: 'Картинки, лого, SVG и инфографика',
    defaultSurfaceMode: 'persuade',
    aspects: Object.freeze(['1:1', '4:3', '16:9', '2:3']),
    safeZones: Object.freeze({ logoMinPx: 16, minTonesPerShape: 3, monoTestRequired: true }),
    deliverables: Object.freeze(['Vector DNA', 'Logo 16px/Mono Sheet', 'Poster/Zine Layout', 'Craft Checklist']),
  }),
  Object.freeze({
    id: 'social',
    title: 'Соцсети, обложки и презентации',
    defaultSurfaceMode: 'persuade',
    aspects: Object.freeze(['1080x1350', '1080x1920', '1280x720', '1320x2868']),
    safeZones: Object.freeze({
      igCarousel: '1080x1350 (margin 72px)',
      reelsShorts: '1080x1920 (top 250px, bottom 250px)',
      youtubeCover: '1280x720 (text <= 5 words, corner-safe)',
      appStore: '1320x2868 (panorama seam-check)',
    }),
    deliverables: Object.freeze(['Carousel Storyboard', 'Platform Safe-Zone Pack', 'App Store Set', 'PPTX/HTML Deck']),
  }),
]);

export const SCENE_ROLES = Object.freeze([
  'bleed',
  'object',
  'screen',
  'display',
  'split',
  'quiet',
  'practical',
]);

export const MATERIAL_SYSTEMS = Object.freeze([
  Object.freeze({ id: 'brushed-aluminum', title: 'Шлифованный алюминий', surfaceHex: '#F3F5F7', inkHex: '#11161C', neutralHue: 220, neutralChroma: 0.012, accentHue: 215, accentChroma: 0.14, elevation: 'hairline', filmStock: 'Kodak Portra 160', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'matte-obsidian', title: 'Матовый обсидиан', surfaceHex: '#111317', inkHex: '#EEF1F4', neutralHue: 228, neutralChroma: 0.014, accentHue: 188, accentChroma: 0.14, elevation: 'tonal-dark', filmStock: 'Cinestill 800T', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'editorial-newsprint', title: 'Редакционная бумага', surfaceHex: '#F5F4EF', inkHex: '#161614', neutralHue: 88, neutralChroma: 0.012, accentHue: 16, accentChroma: 0.16, elevation: 'flat-rule', filmStock: 'Kodak Tri-X 400', slopTags: Object.freeze(['warm-paper']) }),
  Object.freeze({ id: 'architectural-concrete', title: 'Архитектурный бетон', surfaceHex: '#ECECE9', inkHex: '#181A18', neutralHue: 110, neutralChroma: 0.008, accentHue: 24, accentChroma: 0.15, elevation: 'flat-rule', filmStock: 'Ilford HP5', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'warm-linen-craft', title: 'Тёплый лён', surfaceHex: '#F4F1EA', inkHex: '#1D1B18', neutralHue: 78, neutralChroma: 0.018, accentHue: 145, accentChroma: 0.12, elevation: 'soft-layer', filmStock: 'Kodak Portra 400', slopTags: Object.freeze(['warm-paper']) }),
  Object.freeze({ id: 'technical-blueprint', title: 'Технический чертёж', surfaceHex: '#F2F6FA', inkHex: '#0F1B2B', neutralHue: 230, neutralChroma: 0.018, accentHue: 205, accentChroma: 0.17, elevation: 'grid-line', filmStock: 'Fuji Provia 100F', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'ceramic-alabaster', title: 'Керамический алебастр', surfaceHex: '#FAF9F7', inkHex: '#191918', neutralHue: 75, neutralChroma: 0.006, accentHue: 25, accentChroma: 0.15, elevation: 'soft-layer', filmStock: 'Kodak Gold 200', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'darkroom-silver', title: 'Серебро фотолаборатории', surfaceHex: '#141517', inkHex: '#F0F0EC', neutralHue: 240, neutralChroma: 0.006, accentHue: 44, accentChroma: 0.13, elevation: 'tonal-dark', filmStock: 'Ilford Delta 3200', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'studio-graphite', title: 'Студийный графит', surfaceHex: '#1B1D21', inkHex: '#F2F4F7', neutralHue: 222, neutralChroma: 0.011, accentHue: 158, accentChroma: 0.13, elevation: 'hairline', filmStock: 'Kodak Vision3 500T', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'botanical-velvet', title: 'Ботанический вельвет', surfaceHex: '#F1F4F1', inkHex: '#122018', neutralHue: 148, neutralChroma: 0.015, accentHue: 152, accentChroma: 0.15, elevation: 'soft-layer', filmStock: 'Fuji Pro 400H', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'anodized-titanium', title: 'Анодированный титан', surfaceHex: '#EEF0F2', inkHex: '#13161A', neutralHue: 215, neutralChroma: 0.010, accentHue: 196, accentChroma: 0.14, elevation: 'hairline', filmStock: 'Kodak Ektar 100', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'swiss-signal-white', title: 'Швейцарский белый', surfaceHex: '#FFFFFF', inkHex: '#0F1115', neutralHue: 220, neutralChroma: 0.004, accentHue: 12, accentChroma: 0.19, elevation: 'flat-rule', filmStock: 'Fuji Velvia 50', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'oled-instrument', title: 'OLED-прибор', surfaceHex: '#0B0D10', inkHex: '#ECEFF3', neutralHue: 225, neutralChroma: 0.014, accentHue: 168, accentChroma: 0.15, elevation: 'tonal-dark', filmStock: 'Cinestill 400D', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'raw-kraft-print', title: 'Крафт-полиграфия', surfaceHex: '#EFECE6', inkHex: '#1C1915', neutralHue: 70, neutralChroma: 0.022, accentHue: 205, accentChroma: 0.15, elevation: 'flat-rule', filmStock: 'Kodak Portra 800', slopTags: Object.freeze(['warm-paper']) }),
  Object.freeze({ id: 'frosted-acrylic', title: 'Матовый акрил', surfaceHex: '#F7F8FA', inkHex: '#14171D', neutralHue: 225, neutralChroma: 0.009, accentHue: 200, accentChroma: 0.14, elevation: 'soft-layer', filmStock: 'Kodak Portra 160', slopTags: Object.freeze([]) }),
  Object.freeze({ id: 'mineral-slate', title: 'Минеральный сланец', surfaceHex: '#EDF1F2', inkHex: '#121D21', neutralHue: 200, neutralChroma: 0.014, accentHue: 36, accentChroma: 0.16, elevation: 'hairline', filmStock: 'Kodak Vision3 250D', slopTags: Object.freeze([]) }),
]);

export const MACROSTRUCTURES = Object.freeze([
  Object.freeze({ id: 'bento-asymmetric', title: 'Асимметричное бенто', modalities: Object.freeze(['website', 'software', 'social']), scenes: Object.freeze(['bleed', 'screen', 'split', 'quiet', 'object', 'practical']) }),
  Object.freeze({ id: 'editorial-longread', title: 'Редакционный лонгрид', modalities: Object.freeze(['website', 'graphics', 'social']), scenes: Object.freeze(['display', 'split', 'quiet', 'bleed', 'practical']) }),
  Object.freeze({ id: 'hero-marquee', title: 'Манифест + витрина', modalities: Object.freeze(['website', 'video']), scenes: Object.freeze(['bleed', 'display', 'object', 'screen', 'quiet', 'practical']) }),
  Object.freeze({ id: 'stat-led-evidence', title: 'Доказательство цифрой', modalities: Object.freeze(['website', 'software', 'social']), scenes: Object.freeze(['display', 'screen', 'split', 'quiet', 'practical']) }),
  Object.freeze({ id: 'operator-workbench', title: 'Рабочее место оператора', modalities: Object.freeze(['software', 'website']), scenes: Object.freeze(['screen', 'split', 'practical']) }),
  Object.freeze({ id: 'manifesto-scroll', title: 'Скролл-манифест', modalities: Object.freeze(['website', 'video']), scenes: Object.freeze(['display', 'bleed', 'quiet', 'object', 'split', 'practical']) }),
  Object.freeze({ id: 'photographic-bleed', title: 'Фотография край в край', modalities: Object.freeze(['photo', 'website', 'graphics']), scenes: Object.freeze(['bleed', 'quiet', 'split', 'object', 'practical']) }),
  Object.freeze({ id: 'quote-led-story', title: 'История через тезис', modalities: Object.freeze(['website', 'social', 'photo']), scenes: Object.freeze(['display', 'split', 'quiet', 'bleed', 'practical']) }),
  Object.freeze({ id: 'type-specimen', title: 'Типографический постер', modalities: Object.freeze(['graphics', 'website', 'social']), scenes: Object.freeze(['display', 'quiet', 'split', 'practical']) }),
  Object.freeze({ id: 'catalogue-index', title: 'Каталог-индекс', modalities: Object.freeze(['website', 'software', 'graphics']), scenes: Object.freeze(['split', 'object', 'screen', 'quiet', 'practical']) }),
  Object.freeze({ id: 'split-studio', title: 'Двухколоночная студия', modalities: Object.freeze(['website', 'software', 'photo']), scenes: Object.freeze(['split', 'bleed', 'object', 'quiet', 'practical']) }),
  Object.freeze({ id: 'narrative-workflow', title: 'Пошаговый маршрут', modalities: Object.freeze(['website', 'software', 'video']), scenes: Object.freeze(['screen', 'split', 'object', 'quiet', 'practical']) }),
  Object.freeze({ id: 'portfolio-rhythm', title: 'Ритм портфолио', modalities: Object.freeze(['website', 'photo', 'graphics']), scenes: Object.freeze(['bleed', 'display', 'object', 'quiet', 'split', 'practical']) }),
  Object.freeze({ id: 'map-spatial', title: 'Пространственная карта', modalities: Object.freeze(['software', 'website']), scenes: Object.freeze(['screen', 'bleed', 'split', 'practical']) }),
  Object.freeze({ id: 'component-playground', title: 'Живая песочница', modalities: Object.freeze(['software', 'website']), scenes: Object.freeze(['screen', 'object', 'split', 'practical']) }),
  Object.freeze({ id: 'carousel-8-slide', title: 'Карусель 8 слайдов (IG/TG/LI)', modalities: Object.freeze(['social', 'graphics']), scenes: Object.freeze(['display', 'split', 'quiet', 'object', 'practical']) }),
  Object.freeze({ id: 'appstore-panorama', title: 'Панорама App Store (1320×2868)', modalities: Object.freeze(['social', 'software']), scenes: Object.freeze(['bleed', 'screen', 'display', 'object']) }),
  Object.freeze({ id: 'shotcraft-storyboard', title: 'Раскадровка видео (16:9 / 9:16)', modalities: Object.freeze(['video', 'photo']), scenes: Object.freeze(['bleed', 'object', 'display', 'split', 'quiet']) }),
  Object.freeze({ id: 'poster-zine', title: 'Постер-зин', modalities: Object.freeze(['graphics', 'photo', 'social']), scenes: Object.freeze(['display', 'bleed', 'quiet']) }),
  Object.freeze({ id: 'deck-swiss-grid', title: 'Презентация (швейцарская сетка)', modalities: Object.freeze(['social', 'graphics']), scenes: Object.freeze(['display', 'split', 'object', 'quiet', 'practical']) }),
  Object.freeze({ id: 'brand-identity-sheet', title: 'Лист бренд-айдентики (лого + кит)', modalities: Object.freeze(['graphics', 'photo', 'website']), scenes: Object.freeze(['display', 'object', 'split', 'quiet']) }),
]);

export const STEERING_VERBS = Object.freeze([
  'bolder',
  'quieter',
  'distill',
  'clarify',
  'colorize',
  'typeset',
  'animate',
  'delight',
  'harden',
  'polish',
  'critique',
]);

export const CRAFT_CHECKLIST_14 = Object.freeze([
  Object.freeze({ id: 'light', domain: 'visual', question: 'Един ли источник света (освещённая сторона, тень, контактная тень)?' }),
  Object.freeze({ id: 'tones', domain: 'visual', question: 'Несут ли основные формы минимум 3 тона (свет, полутон, тень)?' }),
  Object.freeze({ id: 'material', domain: 'visual', question: 'Читается ли материал (матовый, металл, стекло, бумага) по бликам и текстуре?' }),
  Object.freeze({ id: 'scales', domain: 'visual', question: 'Есть ли 3 масштаба детализации (силуэт, узлы, мелкие метки)?' }),
  Object.freeze({ id: 'size', domain: 'layout', question: 'Заполняет ли визуал кадр осмысленно, без эффекта «марки в пустоте»?' }),
  Object.freeze({ id: 'density', domain: 'ui', question: 'Показывает ли экран реальный рабочий сценарий с лаконичным текстом?' }),
  Object.freeze({ id: 'focal', domain: 'layout', question: 'Есть ли одна главная фокусная точка на первый взгляд?' }),
  Object.freeze({ id: 'edges', domain: 'layout', question: 'Согласованы ли вложенные радиусы, 1px линии и единое направление теней?' }),
  Object.freeze({ id: 'alignment', domain: 'layout', question: 'Выровнены ли колонки, базовые линии и ритм отступов по единой сетке?' }),
  Object.freeze({ id: 'type', domain: 'typography', question: 'Не более 3 ступеней кегля внутри блока и ясный контраст иерархии?' }),
  Object.freeze({ id: 'sharp', domain: 'media', question: 'Резки ли изображения на 2x и осмыслен ли кроп под композицию?' }),
  Object.freeze({ id: 'contrast', domain: 'a11y', question: 'Отделяется ли объект/текст от фона по WCAG >= 4.5:1 и APCA?' }),
  Object.freeze({ id: 'consistency', domain: 'brand', question: 'Ощущается ли вся серия как работа «одной руки» (свет, палитра, толщина линий)?' }),
  Object.freeze({ id: 'compare', domain: 'review', question: 'Что при слепом сравнении с эталоном выглядит дешевле и требует первой правки?' }),
]);

export const MEDIA_PROVIDER_CATALOG = Object.freeze([
  Object.freeze({ id: 'nano-banana', title: 'Nano Banana (image-generator)', kind: 'image', tier: 'active', envKey: '', notes: 'Встроенный генератор изображений сессии.' }),
  Object.freeze({ id: 'minimax-mmx', title: 'MiniMax (mmx-cli)', kind: 'multimodal', tier: 'active', envKey: '', binary: 'mmx', notes: 'Фото, видео, озвучка и музыка через CLI.' }),
  Object.freeze({ id: 'local-cdp-browser', title: 'Chrome / Edge (CDP Render)', kind: 'render', tier: 'active', envKey: '', binary: 'chrome|edge', notes: 'Скриншоты, 8 ширин, 25% тест и карусели без Playwright.' }),
  Object.freeze({ id: 'openai-image', title: 'OpenAI GPT-Image', kind: 'image', tier: 'cloud_slot', envKey: 'OPENAI_API_KEY', notes: 'Облачный слот для фотореализма и обложек.' }),
  Object.freeze({ id: 'flux-fal', title: 'Flux (fal.ai / BFL)', kind: 'image', tier: 'cloud_slot', envKey: 'FAL_KEY|BFL_API_KEY', notes: 'Облачный слот для редакционной фотографии.' }),
  Object.freeze({ id: 'google-imagen-veo', title: 'Google Imagen / Veo', kind: 'image_video', tier: 'cloud_slot', envKey: 'GOOGLE_AI_API_KEY', notes: 'Облачный слот для фото и видеосцен.' }),
  Object.freeze({ id: 'kling-video', title: 'Kling Video', kind: 'video', tier: 'cloud_slot', envKey: 'KLING_API_KEY', notes: 'Облачный слот для кинематографичных видео-шотов.' }),
  Object.freeze({ id: 'runway-gen', title: 'Runway Gen', kind: 'video', tier: 'cloud_slot', envKey: 'RUNWAYML_API_SECRET', notes: 'Облачный слот для генеративного видео и монтажа.' }),
  Object.freeze({ id: 'elevenlabs-tts', title: 'ElevenLabs Voice/SFX', kind: 'audio', tier: 'cloud_slot', envKey: 'ELEVENLABS_API_KEY', notes: 'Облачный слот для дикторской озвучки и SFX.' }),
  Object.freeze({ id: 'remotion-ffmpeg', title: 'FFmpeg / Remotion Assembler', kind: 'video', tier: 'local_runtime', envKey: '', binary: 'ffmpeg', notes: 'Сборка MP4, субтитров SRT, склейки и -14 LUFS.' }),
  Object.freeze({ id: 'comfyui-local', title: 'ComfyUI (Local Workflow)', kind: 'image_video', tier: 'local_slot', envKey: 'COMFYUI_URL', notes: 'Будущий локальный контур (Flux/SDXL/ControlNet).' }),
  Object.freeze({ id: 'local-flux-video', title: 'Local Flux / Wan / LTX-Video', kind: 'video', tier: 'local_slot', envKey: 'LOCAL_MEDIA_ENDPOINT', notes: 'Будущий офлайн-рендер фото и видео на GPU.' }),
]);

const CYRILLIC_FRIENDLY_PAIRS = Object.freeze([
  Object.freeze({ display_family: 'Manrope', ui_family: 'Golos Text', mono_family: 'JetBrains Mono', tracking_pct: 2 }),
  Object.freeze({ display_family: 'Onest', ui_family: 'Onest', mono_family: 'JetBrains Mono', tracking_pct: 2 }),
  Object.freeze({ display_family: 'Golos Text', ui_family: 'Golos Text', mono_family: 'IBM Plex Mono', tracking_pct: 2 }),
  Object.freeze({ display_family: 'Space Grotesk', ui_family: 'Golos Text', mono_family: 'JetBrains Mono', tracking_pct: 3 }),
  Object.freeze({ display_family: 'IBM Plex Sans', ui_family: 'IBM Plex Sans', mono_family: 'IBM Plex Mono', tracking_pct: 2 }),
]);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
}

function isDarkHex(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 120;
}

function seededInt(seedHex, offset, modulus) {
  const slice = seedHex.slice(offset % 48, (offset % 48) + 8).padEnd(8, '0');
  return parseInt(slice, 16) % Math.max(1, modulus);
}

function findSurfaceMode(id) {
  return SURFACE_MODES.find((m) => m.id === id) || SURFACE_MODES[0];
}

function findModality(id) {
  return STUDIO_MODALITIES.find((m) => m.id === id) || STUDIO_MODALITIES[0];
}

function findMaterial(id) {
  return MATERIAL_SYSTEMS.find((m) => m.id === id) || MATERIAL_SYSTEMS[0];
}

function findMacrostructure(id) {
  return MACROSTRUCTURES.find((m) => m.id === id) || MACROSTRUCTURES[0];
}

function buildPhotoDirection(material, modality, surfaceMode) {
  const dark = isDarkHex(material.surfaceHex);
  const isPortraitOrSocial = modality === 'photo' || modality === 'social';
  return {
    optics: {
      focal_mm: isPortraitOrSocial ? '50-85mm' : '35mm',
      aperture: isPortraitOrSocial ? 'f/2.0-f/4.0' : 'f/4.0-f/8.0',
      viewpoint: modality === 'software' ? 'straight-on macro UI crop' : 'eye-level architectural framing',
    },
    lighting: {
      setup: dark ? 'motivated key + subtle rim + dark negative fill' : 'diffused window key + soft bounce fill',
      contrast_ratio: dark ? '4:1' : '2:1',
      kelvin: dark ? 3400 : 5200,
    },
    film_color: {
      stock: material.filmStock,
      grain_pct: surfaceMode === 'operate' ? 0 : 3,
      halation: dark && surfaceMode === 'experience',
      anchor_hex: [material.surfaceHex, material.inkHex],
      max_highlight_clip_pct: 2,
    },
    composition: {
      rule: modality === 'social' ? 'negative-space-for-headline' : 'rule-of-thirds-asymmetric',
      aspect: findModality(modality).aspects[0],
    },
    negative: [
      'plastic skin',
      'oversaturated HDR',
      'orange-teal cliché',
      'warped hands or text',
      'beauty-filter smoothing',
      'floating glow orbs',
    ],
  };
}

function buildMotionDna(surfaceMode, modality) {
  const mode = findSurfaceMode(surfaceMode);
  const restrained = mode.motionCeiling === 'restrained' || mode.motionCeiling === 'subtle';
  return {
    easing: restrained ? 'cubic-bezier(0.2, 0, 0, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)',
    enter_ms: restrained ? 180 : 480,
    exit_ms: restrained ? 140 : 280,
    view_transitions: true,
    reduced_motion_fallback: true,
    scroll_story: mode.allowScrollStory && modality !== 'software',
    video_cut_sec: modality === 'video' ? [1.5, 2.5] : null,
    target_lufs: modality === 'video' ? -14 : null,
  };
}

function detectCreamSerifTerracottaCliche(dna, material) {
  const tags = material?.slopTags || [];
  const hasWarmPaper = tags.includes('warm-paper');
  const display = String(dna?.axes?.typography?.display_family || '').toLowerCase();
  const isSerif = /serif|playfair|fraunces|garamond|bodoni|cormorant|newsreader/.test(display);
  const hue = Number(dna?.axes?.color?.accent_hue ?? 180);
  const isTerracotta = hue >= 8 && hue <= 34;
  return hasWarmPaper && isSerif && isTerracotta;
}

/**
 * 6-tier Priority Rule Resolver:
 * safety > accessibility > platform > brand_truth > style > preferences.
 */
export function resolveDesignRules({ brief = {}, dna = {}, overrides = {}, waivers = [] } = {}) {
  const blockers = [];
  const warnings = [];
  const appliedWaivers = [];
  const waiverSet = new Set(Array.isArray(waivers) ? waivers.map((w) => String(w || '').trim()).filter(Boolean) : []);
  const mode = findSurfaceMode(dna?.surface_mode || brief?.surface_mode || findModality(dna?.modality || brief?.modality).defaultSurfaceMode);
  const modality = findModality(dna?.modality || brief?.modality || 'website');
  const material = findMaterial(dna?.material || 'brushed-aluminum');
  const brandLocked = Boolean(brief?.brand_truth?.locked || dna?.brand_truth?.locked);

  // Tier 1: safety
  if (dna?.axes?.iconography?.allow_raw_html === true) {
    blockers.push({ tier: 'safety', id: 'SAFE-RAW-HTML', message: 'Небезопасный raw HTML запрещён независимо от стиля и бренда.' });
  }
  if (dna?.axes?.iconography?.allow_emoji_in_ui === true && modality.id !== 'social') {
    warnings.push({ tier: 'safety', id: 'STYLE-EMOJI-UI', message: 'Системные эмодзи в контролах запрещены; используйте df-stroke-24.' });
  }

  // Tier 2: accessibility
  const surfaceHex = /^#[0-9a-f]{6}$/i.test(String(dna?.axes?.color?.surface_hex || ''))
    ? String(dna.axes.color.surface_hex)
    : material.surfaceHex;
  const accentHue = Number(dna?.axes?.color?.accent_hue ?? material.accentHue);
  const accentChroma = Number(dna?.axes?.color?.accent_chroma ?? material.accentChroma);
  const dark = isDarkHex(surfaceHex);
  const fgHex = dark ? '#0B0D10' : '#FFFFFF';
  const solved = solveAccentForTheme({
    hue: accentHue,
    chroma: accentChroma,
    surfaceHex,
    fgHex,
    minWcagOnSurface: 3.0,
    minApcaOnSurface: 40,
    minWcagOnFg: 4.5,
    minApcaOnFg: 75,
    preferDarker: !dark,
  });
  const providedAccentHex = /^#[0-9a-f]{6}$/i.test(String(dna?.axes?.color?.accent_hex || ''))
    ? String(dna.axes.color.accent_hex)
    : '';
  const effectiveWcagFg = providedAccentHex ? contrastRatio(fgHex, providedAccentHex) : Number(solved.wcagFg);
  const effectiveWcagSurface = providedAccentHex ? contrastRatio(providedAccentHex, surfaceHex) : Number(solved.wcagSurface);
  const requestedWcag = Number(overrides?.minWcag ?? 4.5);
  if (requestedWcag < 4.5) {
    blockers.push({ tier: 'accessibility', id: 'A11Y-WCAG-FLOOR', message: `Попытка снизить контраст (${requestedWcag}:1) ниже обязательного пола 4.5:1 отклонена.` });
  }
  if (effectiveWcagFg < 4.5) {
    blockers.push({ tier: 'accessibility', id: 'A11Y-ACCENT-CONTRAST', message: `Контраст акцента ${Math.round(effectiveWcagFg * 100) / 100}:1 ниже пола WCAG 4.5:1.` });
  }
  if (providedAccentHex && effectiveWcagSurface < 3.0) {
    warnings.push({ tier: 'accessibility', id: 'A11Y-ACCENT-SURFACE', message: `Контраст акцента к поверхности ${Math.round(effectiveWcagSurface * 100) / 100}:1 ниже 3.0:1.` });
  }
  if (dna?.motion_dna?.reduced_motion_fallback === false) {
    blockers.push({ tier: 'accessibility', id: 'A11Y-REDUCED-MOTION', message: 'Отключение reduced_motion_fallback запрещено.' });
  }

  // Tier 3: platform
  if (mode.id === 'operate' && dna?.motion_dna?.scroll_story === true) {
    blockers.push({ tier: 'platform', id: 'PLAT-OPERATE-SCROLL', message: 'В режиме Operate запрещён scroll-story / scroll-jacking.' });
  }
  if (modality.id === 'social' && !dna?.social_safe_zones) {
    blockers.push({ tier: 'platform', id: 'PLAT-SOCIAL-SAFEZONE', message: 'Для соцсетей обязательны platform safe-zones.' });
  }

  // Tier 4 & 5: brand_truth vs style (anti-slop 2025/2026)
  const isPurpleNeon = accentHue >= 262 && accentHue <= 298 && accentChroma >= 0.14;
  if (isPurpleNeon) {
    if (brandLocked) {
      warnings.push({ tier: 'brand_truth', id: 'BRAND-OVERRIDES-PURPLE', message: 'Фиолетовый акцент сохранён по brand_truth.locked.' });
    } else if (waiverSet.has('SLOP-PURPLE-2025')) {
      appliedWaivers.push('SLOP-PURPLE-2025');
    } else {
      warnings.push({ tier: 'style', id: 'SLOP-PURPLE-2025', message: 'Обнаружен штамп AI-purple/neon. Сместите OKLCH-тон или зафиксируйте brand_truth.' });
    }
  }
  if (detectCreamSerifTerracottaCliche(dna, material)) {
    if (brandLocked) {
      warnings.push({ tier: 'brand_truth', id: 'BRAND-OVERRIDES-2026-CLICHE', message: 'Связка warm-paper + serif + terracotta сохранена по brand_truth.locked.' });
    } else if (waiverSet.has('SLOP-CREAM-TERRACOTTA-2026')) {
      appliedWaivers.push('SLOP-CREAM-TERRACOTTA-2026');
    } else {
      warnings.push({ tier: 'style', id: 'SLOP-CREAM-TERRACOTTA-2026', message: 'Слоп-фингерпринт 2026: «кремовая бумага + антиква + терракот». Смените материал или шрифт.' });
    }
  }

  return {
    ok: blockers.length === 0,
    precedence: RULE_PRECEDENCE,
    blockers,
    warnings,
    appliedWaivers,
    effectiveRules: {
      surfaceMode: mode.id,
      modality: modality.id,
      minWcag: 4.5,
      allowScrollStory: mode.allowScrollStory && modality.id !== 'software',
      maxPrimaryCtaPerZone: mode.maxPrimaryCtaPerZone,
      solvedAccent: solved,
    },
  };
}

export function computeLookDistance(dnaA, dnaB) {
  if (!dnaA || !dnaB) return 1;
  let similarity = 0;
  const weights = { archetype: 0.18, material: 0.22, macrostructure: 0.22, font: 0.14, surfaceMode: 0.08, hue: 0.16 };
  if (dnaA.archetype && dnaA.archetype === dnaB.archetype) similarity += weights.archetype;
  if (dnaA.material && dnaA.material === dnaB.material) similarity += weights.material;
  if (dnaA.macrostructure && dnaA.macrostructure === dnaB.macrostructure) similarity += weights.macrostructure;
  if (dnaA.axes?.typography?.display_family && dnaA.axes.typography.display_family === dnaB.axes?.typography?.display_family) similarity += weights.font;
  if (dnaA.surface_mode && dnaA.surface_mode === dnaB.surface_mode) similarity += weights.surfaceMode;

  const hA = Number(dnaA.axes?.color?.accent_hue ?? 0);
  const hB = Number(dnaB.axes?.color?.accent_hue ?? 180);
  const raw = Math.abs(hA - hB) % 360;
  const hueDist = raw > 180 ? 360 - raw : raw;
  if (hueDist < 30) similarity += weights.hue * (1 - hueDist / 30);

  return Math.round(Math.max(0, Math.min(1, 1 - similarity)) * 1000) / 1000;
}

function buildDnaV2Candidate({ projectId, arch, material, macro, fontPair, modality, surfaceMode, hueShift, ledger }) {
  const accentHue = (material.accentHue + hueShift + 360) % 360;
  const dark = isDarkHex(material.surfaceHex);
  const solved = solveAccentForTheme({
    hue: accentHue,
    chroma: material.accentChroma,
    surfaceHex: material.surfaceHex,
    fgHex: dark ? '#0B0D10' : '#FFFFFF',
    minWcagOnSurface: 3.0,
    minApcaOnSurface: 40,
    minWcagOnFg: 4.5,
    minApcaOnFg: 75,
    preferDarker: !dark,
  });

  const dna = {
    schema_id: SCHEMA_DNA_V2,
    project_id: projectId,
    modality,
    surface_mode: surfaceMode,
    archetype: arch.id,
    material: material.id,
    macrostructure: macro.id,
    direction_lock: true,
    scene_plan: macro.scenes,
    axes: {
      domain_mood: arch.domainMood || ['precise', 'calm'],
      grid: arch.grid || { system: '12-col', max_nav_depth: 2 },
      density: findSurfaceMode(surfaceMode).defaultDensity,
      typography: {
        display_family: fontPair.display_family,
        ui_family: fontPair.ui_family,
        mono_family: fontPair.mono_family,
        cyrillic_tracking_pct: fontPair.tracking_pct,
      },
      color: {
        space: 'oklch',
        surface_hex: material.surfaceHex,
        ink_hex: material.inkHex,
        neutral_hue: material.neutralHue,
        neutral_chroma: material.neutralChroma,
        accent_hue: accentHue,
        accent_chroma: material.accentChroma,
        accent_hex: solved.hex,
        themes: ['light', 'dark', 'high-contrast'],
      },
      surfaces: {
        material_id: material.id,
        elevation_model: material.elevation,
        max_card_nesting_depth: 2,
      },
      iconography: {
        library: 'df-stroke-24',
        stroke_width_px: surfaceMode === 'operate' ? 1.75 : 1.5,
        allow_emoji_in_ui: false,
      },
    },
    photo_direction: buildPhotoDirection(material, modality, surfaceMode),
    motion_dna: buildMotionDna(surfaceMode, modality),
    social_safe_zones: findModality(modality).safeZones,
    steering_log: [],
  };

  const ruleAudit = resolveDesignRules({ dna });
  const minDist = ledger.length === 0
    ? 1
    : ledger.reduce((mn, prev) => Math.min(mn, computeLookDistance(dna, prev)), 1);
  const vectorHash = sha256Hex(JSON.stringify({
    modality,
    surfaceMode,
    archetype: arch.id,
    material: material.id,
    macrostructure: macro.id,
    font: fontPair.display_family,
    hue: accentHue,
  }));

  dna.look_distance_min = minDist;
  dna.rule_audit = { ok: ruleAudit.ok, blockers: ruleAudit.blockers.length, warnings: ruleAudit.warnings.length };
  dna.portfolio_fingerprint = { vector_hash: vectorHash, max_similarity: Math.round((1 - minDist) * 1000) / 1000 };

  return {
    dna,
    preview: {
      archetype: arch.id,
      archetypeTitle: arch.title || arch.id,
      material: material.id,
      materialTitle: material.title,
      macrostructure: macro.id,
      macroTitle: macro.title,
      accentHex: solved.hex,
      wcagFg: solved.wcagFg,
      apcaFg: solved.apcaFg,
      surfaceHex: material.surfaceHex,
      inkHex: material.inkHex,
      displayFont: fontPair.display_family,
      lookDistanceMin: minDist,
    },
  };
}

/**
 * Deterministic 6 -> 3 Direction Dealer.
 * Evaluates 6 decoupled candidates and picks 3 maximally distinct concepts while avoiding Look Ledger repeats.
 */
export function dealDirections({ brief = {}, archetypes = [], existingLedger = [], seed = '' } = {}) {
  const projectId = String(brief.project_id || 'studio-product').trim() || 'studio-product';
  const domain = String(brief.domain || 'digital product').trim();
  const modality = findModality(brief.modality || 'website').id;
  const surfaceMode = findSurfaceMode(brief.surface_mode || findModality(modality).defaultSurfaceMode).id;
  const ledger = Array.isArray(existingLedger) ? existingLedger : [];
  const archPool = Array.isArray(archetypes) && archetypes.length > 0
    ? archetypes
    : [
      { id: 'editorial-swiss', title: 'Editorial Swiss', domainMood: ['precise'], grid: { system: '12-col', max_nav_depth: 2 } },
      { id: 'industrial-precision', title: 'Industrial Precision', domainMood: ['technical'], grid: { system: 'modular-grid', max_nav_depth: 2 } },
      { id: 'architectural-monochrome', title: 'Architectural Monochrome', domainMood: ['calm'], grid: { system: 'editorial-grid', max_nav_depth: 2 } },
    ];
  const macroPool = MACROSTRUCTURES.filter((m) => m.modalities.includes(modality));
  const usableMacros = macroPool.length >= 3 ? macroPool : MACROSTRUCTURES;
  const seedHex = sha256Hex(`${projectId}|${domain}|${modality}|${surfaceMode}|${seed}`);

  const candidates = [];
  for (let i = 0; i < 6; i += 1) {
    const arch = archPool[(seededInt(seedHex, i * 4, archPool.length) + i) % archPool.length];
    const material = MATERIAL_SYSTEMS[(seededInt(seedHex, i * 6 + 2, MATERIAL_SYSTEMS.length) + i * 3) % MATERIAL_SYSTEMS.length];
    const macro = usableMacros[(seededInt(seedHex, i * 5 + 4, usableMacros.length) + i) % usableMacros.length];
    const fontPair = CYRILLIC_FRIENDLY_PAIRS[(seededInt(seedHex, i * 3 + 1, CYRILLIC_FRIENDLY_PAIRS.length) + i) % CYRILLIC_FRIENDLY_PAIRS.length];
    const hueShift = ((i * 59) + seededInt(seedHex, i * 2, 31)) % 360;
    const item = buildDnaV2Candidate({ projectId, arch, material, macro, fontPair, modality, surfaceMode, hueShift, ledger });
    candidates.push(item);
  }

  // Greedy max-min dispersion: pick best against ledger first, then maximize distance from chosen set.
  const remaining = [...candidates];
  const chosen = [];
  remaining.sort((a, b) => (b.dna.look_distance_min - a.dna.look_distance_min) || (Number(b.dna.rule_audit.ok) - Number(a.dna.rule_audit.ok)));
  chosen.push(remaining.shift());

  while (chosen.length < 3 && remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < remaining.length; i += 1) {
      const c = remaining[i].dna;
      const distToChosen = chosen.reduce((mn, picked) => Math.min(mn, computeLookDistance(c, picked.dna)), 1);
      const score = distToChosen * 0.65 + c.look_distance_min * 0.35 + (c.rule_audit.ok ? 0.1 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    chosen.push(remaining.splice(bestIdx, 1)[0]);
  }

  return {
    schema_id: SCHEMA_DNA_V2,
    modality,
    surfaceMode,
    candidatesEvaluated: candidates.length,
    ledgerCheckedCount: ledger.length,
    concepts: chosen.map((c) => c.dna),
    previews: chosen.map((c) => c.preview),
    allDistinctFromLedger: chosen.every((c) => c.dna.look_distance_min >= 0.35),
  };
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Reversible Steering Engine (11 verbs).
 * Always re-solves OKLCH accent contrast so steering never degrades WCAG 4.5:1.
 */
export function applySteeringVerb(inputDna, verb, { reason = '' } = {}) {
  const safeVerb = String(verb || '').trim().toLowerCase();
  if (!STEERING_VERBS.includes(safeVerb)) {
    return { ok: false, error: `INVALID_STEERING_VERB:${safeVerb}` };
  }
  const dna = cloneJson(inputDna || {});
  dna.schema_id = dna.schema_id || SCHEMA_DNA_V2;
  dna.axes = dna.axes || {};
  dna.axes.color = dna.axes.color || { space: 'oklch', surface_hex: '#F3F5F7', ink_hex: '#11161C', accent_hue: 215, accent_chroma: 0.14 };
  dna.axes.typography = dna.axes.typography || { display_family: 'Manrope', ui_family: 'Golos Text', mono_family: 'JetBrains Mono', cyrillic_tracking_pct: 2 };
  dna.axes.surfaces = dna.axes.surfaces || { elevation_model: 'hairline', max_card_nesting_depth: 2 };
  dna.motion_dna = dna.motion_dna || { easing: 'cubic-bezier(0.2, 0, 0, 1)', enter_ms: 220, exit_ms: 160, reduced_motion_fallback: true };
  dna.steering_log = Array.isArray(dna.steering_log) ? dna.steering_log : [];

  const auditBefore = resolveDesignRules({ dna });
  if (safeVerb === 'critique') {
    const checklist = CRAFT_CHECKLIST_14.map((item) => ({
      ...item,
      status: item.id === 'contrast' ? (auditBefore.blockers.some((b) => b.tier === 'accessibility') ? 'check' : 'pass') : 'review_on_render',
    }));
    return {
      ok: true,
      verb: 'critique',
      mutated: false,
      dna,
      ruleAudit: auditBefore,
      checklist,
      suggestions: [
        ...auditBefore.blockers.map((b) => `[BLOCKER:${b.tier}] ${b.message}`),
        ...auditBefore.warnings.map((w) => `[WARN:${w.tier}] ${w.message}`),
      ],
    };
  }

  const inversePatch = {
    density: dna.axes.density,
    accent_hue: dna.axes.color.accent_hue,
    accent_chroma: dna.axes.color.accent_chroma,
    display_family: dna.axes.typography.display_family,
    ui_family: dna.axes.typography.ui_family,
    mono_family: dna.axes.typography.mono_family,
    cyrillic_tracking_pct: dna.axes.typography.cyrillic_tracking_pct,
    elevation_model: dna.axes.surfaces.elevation_model,
    max_card_nesting_depth: dna.axes.surfaces.max_card_nesting_depth,
    enter_ms: dna.motion_dna.enter_ms,
    exit_ms: dna.motion_dna.exit_ms,
    reduced_motion_fallback: dna.motion_dna.reduced_motion_fallback,
    steering_log_len: dna.steering_log.length,
  };
  const patch = {};

  if (safeVerb === 'bolder') {
    dna.axes.color.accent_chroma = Math.min(0.22, Math.round((Number(dna.axes.color.accent_chroma ?? 0.14) + 0.04) * 1000) / 1000);
    dna.axes.density = 'spacious';
    dna.motion_dna.enter_ms = Math.min(720, Number(dna.motion_dna.enter_ms ?? 240) + 120);
    patch.accent_chroma = dna.axes.color.accent_chroma;
    patch.density = dna.axes.density;
    patch.enter_ms = dna.motion_dna.enter_ms;
  } else if (safeVerb === 'quieter') {
    dna.axes.color.accent_chroma = Math.max(0.06, Math.round((Number(dna.axes.color.accent_chroma ?? 0.14) - 0.04) * 1000) / 1000);
    dna.axes.surfaces.elevation_model = 'flat-rule';
    dna.motion_dna.enter_ms = Math.max(140, Number(dna.motion_dna.enter_ms ?? 240) - 80);
    patch.accent_chroma = dna.axes.color.accent_chroma;
    patch.elevation_model = dna.axes.surfaces.elevation_model;
    patch.enter_ms = dna.motion_dna.enter_ms;
  } else if (safeVerb === 'distill') {
    dna.axes.surfaces.max_card_nesting_depth = 1;
    dna.axes.density = 'spacious';
    patch.max_card_nesting_depth = 1;
    patch.density = 'spacious';
  } else if (safeVerb === 'clarify') {
    dna.axes.typography.cyrillic_tracking_pct = Math.max(2, Number(dna.axes.typography.cyrillic_tracking_pct ?? 2) + 1);
    dna.axes.density = 'comfortable';
    patch.cyrillic_tracking_pct = dna.axes.typography.cyrillic_tracking_pct;
    patch.density = 'comfortable';
  } else if (safeVerb === 'colorize') {
    dna.axes.color.accent_hue = (Number(dna.axes.color.accent_hue ?? 215) + 43) % 360;
    patch.accent_hue = dna.axes.color.accent_hue;
  } else if (safeVerb === 'typeset') {
    const idx = CYRILLIC_FRIENDLY_PAIRS.findIndex((p) => p.display_family === dna.axes.typography.display_family);
    const nextPair = CYRILLIC_FRIENDLY_PAIRS[(idx + 1) % CYRILLIC_FRIENDLY_PAIRS.length];
    dna.axes.typography.display_family = nextPair.display_family;
    dna.axes.typography.ui_family = nextPair.ui_family;
    dna.axes.typography.mono_family = nextPair.mono_family;
    dna.axes.typography.cyrillic_tracking_pct = nextPair.tracking_pct;
    patch.display_family = nextPair.display_family;
  } else if (safeVerb === 'animate') {
    dna.motion_dna.enter_ms = dna.surface_mode === 'operate' ? 220 : 520;
    dna.motion_dna.exit_ms = dna.surface_mode === 'operate' ? 160 : 300;
    dna.motion_dna.reduced_motion_fallback = true;
    patch.enter_ms = dna.motion_dna.enter_ms;
    patch.exit_ms = dna.motion_dna.exit_ms;
  } else if (safeVerb === 'delight') {
    dna.motion_dna.enter_ms = Math.min(480, Math.max(200, Number(dna.motion_dna.enter_ms ?? 240) + 60));
    patch.enter_ms = dna.motion_dna.enter_ms;
  } else if (safeVerb === 'harden') {
    dna.axes.surfaces.max_card_nesting_depth = Math.min(2, Number(dna.axes.surfaces.max_card_nesting_depth ?? 2));
    dna.motion_dna.reduced_motion_fallback = true;
    dna.axes.density = dna.surface_mode === 'operate' ? 'compact' : 'comfortable';
    patch.reduced_motion_fallback = true;
    patch.density = dna.axes.density;
  } else if (safeVerb === 'polish') {
    dna.axes.surfaces.elevation_model = 'hairline';
    dna.axes.typography.cyrillic_tracking_pct = 2;
    patch.elevation_model = 'hairline';
    patch.cyrillic_tracking_pct = 2;
  }

  // Re-solve accent to preserve WCAG 4.5:1 regardless of steering mutation.
  const dark = isDarkHex(dna.axes.color.surface_hex || '#FFFFFF');
  const solved = solveAccentForTheme({
    hue: dna.axes.color.accent_hue,
    chroma: dna.axes.color.accent_chroma,
    surfaceHex: dna.axes.color.surface_hex || '#FFFFFF',
    fgHex: dark ? '#0B0D10' : '#FFFFFF',
    minWcagOnSurface: 3.0,
    minApcaOnSurface: 40,
    minWcagOnFg: 4.5,
    minApcaOnFg: 75,
    preferDarker: !dark,
  });
  dna.axes.color.accent_hex = solved.hex;
  dna.steering_log.push({ verb: safeVerb, reason: String(reason || '').slice(0, 120) });

  const ruleAudit = resolveDesignRules({ dna });
  dna.rule_audit = { ok: ruleAudit.ok, blockers: ruleAudit.blockers.length, warnings: ruleAudit.warnings.length };
  return {
    ok: ruleAudit.ok,
    verb: safeVerb,
    mutated: true,
    dna,
    patch,
    inversePatch,
    ruleAudit,
  };
}

export function undoSteeringPatch(inputDna, inversePatch) {
  if (!inputDna || !inversePatch || typeof inversePatch !== 'object') {
    return { ok: false, error: 'INVALID_UNDO_PATCH' };
  }
  const dna = cloneJson(inputDna);
  if (inversePatch.density !== undefined) dna.axes.density = inversePatch.density;
  if (inversePatch.accent_hue !== undefined) dna.axes.color.accent_hue = inversePatch.accent_hue;
  if (inversePatch.accent_chroma !== undefined) dna.axes.color.accent_chroma = inversePatch.accent_chroma;
  if (inversePatch.display_family !== undefined) dna.axes.typography.display_family = inversePatch.display_family;
  if (inversePatch.ui_family !== undefined) dna.axes.typography.ui_family = inversePatch.ui_family;
  if (inversePatch.mono_family !== undefined) dna.axes.typography.mono_family = inversePatch.mono_family;
  if (inversePatch.cyrillic_tracking_pct !== undefined) dna.axes.typography.cyrillic_tracking_pct = inversePatch.cyrillic_tracking_pct;
  if (inversePatch.elevation_model !== undefined) dna.axes.surfaces.elevation_model = inversePatch.elevation_model;
  if (inversePatch.max_card_nesting_depth !== undefined) dna.axes.surfaces.max_card_nesting_depth = inversePatch.max_card_nesting_depth;
  if (inversePatch.enter_ms !== undefined) dna.motion_dna.enter_ms = inversePatch.enter_ms;
  if (inversePatch.exit_ms !== undefined) dna.motion_dna.exit_ms = inversePatch.exit_ms;
  if (inversePatch.reduced_motion_fallback !== undefined) dna.motion_dna.reduced_motion_fallback = inversePatch.reduced_motion_fallback;
  if (Number.isInteger(inversePatch.steering_log_len) && Array.isArray(dna.steering_log)) {
    dna.steering_log = dna.steering_log.slice(0, inversePatch.steering_log_len);
  }
  const dark = isDarkHex(dna.axes?.color?.surface_hex || '#FFFFFF');
  const solved = solveAccentForTheme({
    hue: dna.axes.color.accent_hue,
    chroma: dna.axes.color.accent_chroma,
    surfaceHex: dna.axes.color.surface_hex || '#FFFFFF',
    fgHex: dark ? '#0B0D10' : '#FFFFFF',
    minWcagOnSurface: 3.0,
    minApcaOnSurface: 40,
    minWcagOnFg: 4.5,
    minApcaOnFg: 75,
    preferDarker: !dark,
  });
  dna.axes.color.accent_hex = solved.hex;
  const ruleAudit = resolveDesignRules({ dna });
  dna.rule_audit = { ok: ruleAudit.ok, blockers: ruleAudit.blockers.length, warnings: ruleAudit.warnings.length };
  return { ok: ruleAudit.ok, dna, ruleAudit };
}

const SLOP_BUZZWORDS_RU = Object.freeze([
  /инновационн\p{L}*/giu,
  /революционн\p{L}*/giu,
  /премиальн\p{L}*/giu,
  /уникальн\p{L}*/giu,
  /синерг\p{L}*/giu,
  /нового\s+поколения/giu,
  /бесшовн\p{L}*/giu,
  /экосистем[аы]\s+будущего/giu,
]);
const SLOP_BUZZWORDS_EN = Object.freeze([
  /\bgame-?chang(?:er|ing)\b/gi,
  /\bseamless(?:ly)?\b/gi,
  /\bunlock\s+the\s+power\b/gi,
  /\belevate\s+your\b/gi,
  /\bnext-?gen(?:eration)?\b/gi,
  /\ball-in-one\s+solution\b/gi,
  /\bsynergy\b/gi,
  /\brevolutionary\b/gi,
]);
const FAKE_PROOF_RE = /(?:10[,\s\u00a0]?000\+?\s*(?:команд|клиентов|teams|users)|#\s?1\s*(?:platform|платформа|в мире)|trusted\s+by\s+millions)/giu;
const WEAK_CTA_RE = /(?:^|[^\p{L}])(?:узнать\s+больше|подробнее|нажмите\s+здесь|learn\s+more|click\s+here|submit)(?=$|[^\p{L}])/giu;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

export function lintCopyAndTypography(text, { locale = 'ru', surfaceMode = 'persuade', role = 'hero', fontFamily = '' } = {}) {
  const raw = String(text ?? '');
  const trimmed = raw.trim();
  const words = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
  const findings = [];
  let penalty = 0;

  if (!trimmed) {
    return {
      ok: false,
      score: 0,
      grade: 'F',
      locale,
      metrics: { chars: 0, words: 0, exclamations: 0, emojis: 0 },
      findings: [{ id: 'COPY-EMPTY', severity: 'P1', message: 'Пустой текст нельзя оценить.' }],
      suggestions: ['Добавьте реальный заголовок или CTA с конкретным фактом.'],
    };
  }

  const buzzhits = [];
  for (const re of [...SLOP_BUZZWORDS_RU, ...SLOP_BUZZWORDS_EN]) {
    for (const m of trimmed.matchAll(re)) buzzhits.push(m[0]);
  }
  if (buzzhits.length > 0) {
    penalty += Math.min(35, buzzhits.length * 10);
    findings.push({ id: 'COPY-BUZZWORD', severity: 'P2', message: `AI-штампы: ${[...new Set(buzzhits)].slice(0, 6).join(', ')}. Замените фактом или цифрой.` });
  }

  const fakeProof = trimmed.match(FAKE_PROOF_RE);
  if (fakeProof) {
    penalty += 25;
    findings.push({ id: 'COPY-FAKE-PROOF', severity: 'P1', message: `Подозрительный штамп соц-доказательства: ${fakeProof[0]}. Используйте только подтверждённые цифры.` });
  }

  const weakCta = trimmed.match(WEAK_CTA_RE);
  if (weakCta) {
    penalty += 15;
    findings.push({ id: 'COPY-WEAK-CTA', severity: 'P2', message: `Слабый CTA (${weakCta[0]}). Используйте глагол действия и объект (2–4 слова).` });
  }

  const emojis = trimmed.match(EMOJI_RE) || [];
  if (emojis.length > 0) {
    penalty += Math.min(20, emojis.length * 8);
    findings.push({ id: 'COPY-EMOJI-NOISE', severity: 'P2', message: `Эмодзи в тексте/контроле (${emojis.length} шт.). Для премиум-подачи используйте типографику и SVG.` });
  }

  const exclamations = (trimmed.match(/!/g) || []).length;
  if (/!{2,}/.test(trimmed) || (role === 'hero' && exclamations > 1)) {
    penalty += 10;
    findings.push({ id: 'COPY-EXCLAMATION', severity: 'P3', message: 'Избыточные восклицательные знаки ослабляют доверие.' });
  }

  if (role === 'hero' && words.length > 28) {
    penalty += 12;
    findings.push({ id: 'COPY-HERO-LENGTH', severity: 'P2', message: `Hero слишком длинный (${words.length} слов; цель — до 28 слов для чтения за 3 секунды).` });
  }
  if (role === 'cta' && words.length > 4) {
    penalty += 10;
    findings.push({ id: 'COPY-CTA-LENGTH', severity: 'P2', message: `CTA длиннее 4 слов (${words.length}). Сократите до «Глагол + объект».` });
  }
  if (locale === 'ru' && fontFamily && /^inter$/i.test(fontFamily.trim())) {
    penalty += 10;
    findings.push({ id: 'TYPO-CYRILLIC-INTER', severity: 'P2', message: 'Для RU-подачи избегайте одиночного Inter; выберите Golos Text, Onest или Manrope с трекингом +2%.' });
  }
  if (locale === 'ru' && surfaceMode === 'persuade' && trimmed.length > 160 && role === 'headline') {
    penalty += 8;
    findings.push({ id: 'TYPO-RU-EXPANSION', severity: 'P3', message: 'Кириллица примерно на 25% длиннее EN — проверьте перенос на 390px.' });
  }

  const score = Math.max(0, 100 - penalty);
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';
  return {
    ok: !findings.some((f) => f.severity === 'P1'),
    score,
    grade,
    locale,
    metrics: { chars: trimmed.length, words: words.length, exclamations, emojis: emojis.length },
    findings,
    suggestions: findings.length === 0
      ? ['Текст чистый: без AI-штампов, с фактами и спокойным тоном.']
      : findings.map((f) => f.message),
  };
}

function estimateTokensConservative(text) {
  const s = String(text || '');
  return Math.ceil(s.length / 3.0);
}

/**
 * Context Router: emits ONLY the relevant slice for modality + surfaceMode + DNA.
 */
export function buildStudioContextSlice({ modality = 'website', surfaceMode = '', dna = null, maxTokens = 450 } = {}) {
  const mod = findModality(modality);
  const mode = findSurfaceMode(surfaceMode || dna?.surface_mode || mod.defaultSurfaceMode);
  const mat = findMaterial(dna?.material || 'brushed-aluminum');
  const lines = [
    `[DF Design Studio v3.0 · ${mod.id} / ${mode.id}]`,
    `Precedence: ${RULE_PRECEDENCE.join(' > ')}`,
    `Format: ${mod.title}; aspects=${mod.aspects.join(', ')}`,
    `Density=${mode.defaultDensity}; maxPrimaryCTA=${mode.maxPrimaryCtaPerZone}; motion=${mode.motionCeiling}; scrollStory=${mode.allowScrollStory && mod.id !== 'software'}`,
    `Material=${mat.id} (${mat.surfaceHex}/${mat.inkHex}); film=${mat.filmStock}`,
    `SafeZones: ${JSON.stringify(mod.safeZones)}`,
    'Anti-slop: no raw hex, no purple/neon cliché, no cream+serif+terracotta cliché, no fake stats, no emoji UI controls.',
    'Copy: verbs over slogans, 2-4 words CTA, Cyrillic +2% tracking (Golos/Onest/Manrope).',
  ];
  const cap = Math.max(80, Math.min(2000, Number(maxTokens) || 450));
  let text = lines.join('\n');
  if (estimateTokensConservative(text) > cap) {
    text = text.slice(0, Math.floor(cap * 3));
  }
  return {
    modality: mod.id,
    surfaceMode: mode.id,
    maxTokens: cap,
    estimatedTokens: estimateTokensConservative(text),
    text,
  };
}

/**
 * Evaluates all 12 media providers against boolean runtime probes (never accepts secret values).
 */
export function evaluateMediaProviderReadiness(probes = {}) {
  const envKeys = probes.envKeys || {};
  const list = MEDIA_PROVIDER_CATALOG.map((p) => {
    let status = 'not_configured';
    if (p.id === 'nano-banana') {
      status = probes.hasNanoBanana === true ? 'host_tool' : 'not_configured';
    } else if (p.id === 'local-cdp-browser') {
      status = probes.hasChromeOrEdge ? 'ready' : 'missing_binary';
    } else if (p.id === 'minimax-mmx') {
      status = probes.hasMmx ? 'ready' : 'missing_binary';
    } else if (p.id === 'remotion-ffmpeg') {
      status = probes.hasFfmpeg ? 'ready' : 'missing_binary';
    } else if (p.tier === 'local_slot') {
      status = envKeys[p.envKey] ? 'configured_unverified' : 'planned_local';
    } else if (p.envKey) {
      const anySet = p.envKey.split('|').some((k) => Boolean(envKeys[k]));
      status = anySet ? 'configured_unverified' : 'not_configured';
    }
    return {
      id: p.id,
      title: p.title,
      kind: p.kind,
      tier: p.tier,
      envKey: p.envKey,
      status,
      notes: p.notes,
    };
  });
  return {
    total: list.length,
    ready: list.filter((x) => x.status === 'ready').length,
    hostTool: list.filter((x) => x.status === 'host_tool').length,
    configuredUnverified: list.filter((x) => x.status === 'configured_unverified').length,
    notConfigured: list.filter((x) => x.status === 'not_configured').length,
    missingBinary: list.filter((x) => x.status === 'missing_binary').length,
    plannedLocal: list.filter((x) => x.status === 'planned_local').length,
    items: list,
  };
}
