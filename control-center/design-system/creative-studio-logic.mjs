/**
 * DF Design Studio v3.0 (Wave 3, T-572) — Pure L1a Multimodal Creative Core:
 *   1) Photo & Image Direction Engine (Prompt-as-Code YAML + 5 provider payloads)
 *   2) Logo & SVG Craft Auditor (security, viewBox, 16px, monochrome, squint)
 *   3) Social Media, App Store & Deck Factory (6 formats, 8 paradigms, safe-zones, seam check)
 * 100% clean-room original code. Zero IO, zero global/process/clock/randomness.
 */
import crypto from 'node:crypto';
import { contrastRatio } from './color-math.mjs';
import { lintCopyAndTypography } from './studio-v3-core.mjs';

export const PHOTO_STYLE_PRESETS = Object.freeze([
  Object.freeze({ id: 'editorial-studio-key', title: 'Редакционный студийный свет', focalMm: '85mm', aperture: 'f/4.0', setup: 'large diffused key + subtle bounce fill + negative fill', contrastRatio: '3:1', kelvin: 5200, stock: 'Kodak Portra 160', grainPct: 2, halation: false, viewpoint: 'eye-level clean studio frame' }),
  Object.freeze({ id: 'architectural-daylight', title: 'Архитектурный дневной свет', focalMm: '35mm', aperture: 'f/8.0', setup: 'directional north window daylight + architectural shadow', contrastRatio: '3:1', kelvin: 5600, stock: 'Fuji Provia 100F', grainPct: 1, halation: false, viewpoint: 'orthographic architectural framing' }),
  Object.freeze({ id: 'cinematic-lowkey-35mm', title: 'Кино low-key 35mm', focalMm: '35mm', aperture: 'f/2.0', setup: 'motivated practical key + cool rim + deep negative fill', contrastRatio: '5:1', kelvin: 3400, stock: 'Cinestill 800T', grainPct: 4, halation: true, viewpoint: 'slightly low cinematic eye-line' }),
  Object.freeze({ id: 'product-macro-tactile', title: 'Предметное макро (тактильный материал)', focalMm: '90mm macro', aperture: 'f/5.6', setup: 'raking side key for texture + dark flag + specular card', contrastRatio: '3:1', kelvin: 5000, stock: 'Kodak Ektar 100', grainPct: 1, halation: false, viewpoint: '3/4 tabletop hero angle' }),
  Object.freeze({ id: 'minimal-zine-print', title: 'Минималистичный зин / постер', focalMm: '50mm', aperture: 'f/5.6', setup: 'even gallery daylight + crisp single contact shadow', contrastRatio: '2:1', kelvin: 5400, stock: 'Kodak Portra 400', grainPct: 3, halation: false, viewpoint: 'centered negative-space print frame' }),
  Object.freeze({ id: 'documentary-natural', title: 'Живой документальный кадр', focalMm: '35mm', aperture: 'f/2.8', setup: 'available natural light + honest unpolished environment', contrastRatio: '3:1', kelvin: 4800, stock: 'Kodak Portra 800', grainPct: 3, halation: false, viewpoint: 'candid shoulder-height framing' }),
  Object.freeze({ id: 'isometric-industrial-render', title: 'Промышленный 3D-макет без пластика', focalMm: '70mm', aperture: 'f/8.0', setup: 'calibrated studio HDRI + matte roughness variation + contact shadow', contrastRatio: '3:1', kelvin: 5500, stock: 'Neutral Linear sRGB', grainPct: 0, halation: false, viewpoint: 'elevated 30-degree isometric' }),
  Object.freeze({ id: 'monochrome-silver-gelatin', title: 'Ч/Б серебряная желатиновая печать', focalMm: '50mm', aperture: 'f/4.0', setup: 'hard single key + deep tonal roll-off shadows', contrastRatio: '4:1', kelvin: 5600, stock: 'Ilford HP5', grainPct: 4, halation: false, viewpoint: 'classic editorial portrait framing' }),
]);

export const LOGO_PARADIGMS = Object.freeze([
  Object.freeze({ id: 'geometric-monogram', title: 'Геометрическая монограмма' }),
  Object.freeze({ id: 'wordmark-grotesk', title: 'Гротескный вордмарк' }),
  Object.freeze({ id: 'negative-space-emblem', title: 'Эмблема с контрформой' }),
  Object.freeze({ id: 'modular-grid-symbol', title: 'Модульный сеточный знак' }),
  Object.freeze({ id: 'editorial-seal', title: 'Редакционная печать' }),
  Object.freeze({ id: 'industrial-stencil', title: 'Индустриальный трафарет' }),
]);

export const SOCIAL_FORMATS = Object.freeze([
  Object.freeze({ id: 'ig_carousel', title: 'Instagram / TG / VK Карусель', width: 1080, height: 1350, aspect: '4:5', maxHeadlineWords: 9, maxBodyWords: 28, safeZone: Object.freeze({ topPx: 72, rightPx: 72, bottomPx: 72, leftPx: 72 }) }),
  Object.freeze({ id: 'reels_cover', title: 'Reels / Shorts Обложка', width: 1080, height: 1920, aspect: '9:16', maxHeadlineWords: 7, maxBodyWords: 16, safeZone: Object.freeze({ topPx: 250, rightPx: 140, bottomPx: 250, leftPx: 72 }) }),
  Object.freeze({ id: 'youtube_thumb', title: 'YouTube Превью', width: 1280, height: 720, aspect: '16:9', maxHeadlineWords: 5, maxBodyWords: 10, safeZone: Object.freeze({ topPx: 48, rightPx: 48, bottomPx: 72, leftPx: 48, timestampSafeW: 180, timestampSafeH: 64 }) }),
  Object.freeze({ id: 'tg_vk_post', title: 'Telegram / VK Пост', width: 1200, height: 675, aspect: '16:9', maxHeadlineWords: 10, maxBodyWords: 26, safeZone: Object.freeze({ topPx: 48, rightPx: 48, bottomPx: 48, leftPx: 48 }) }),
  Object.freeze({ id: 'appstore_panorama', title: 'App Store Скриншоты (панорама)', width: 1320, height: 2868, aspect: '1320:2868', maxHeadlineWords: 6, maxBodyWords: 14, safeZone: Object.freeze({ topPx: 140, rightPx: 84, bottomPx: 140, leftPx: 84, seamSafePx: 96 }) }),
  Object.freeze({ id: 'deck_16x9', title: 'Презентация / PPTX Слайд', width: 1920, height: 1080, aspect: '16:9', maxHeadlineWords: 10, maxBodyWords: 45, safeZone: Object.freeze({ topPx: 80, rightPx: 96, bottomPx: 80, leftPx: 96 }) }),
]);

export const CAROUSEL_PARADIGMS_8 = Object.freeze([
  Object.freeze({ id: 'specimen-journal', title: 'Журнальный образец' }),
  Object.freeze({ id: 'product-notebook', title: 'Тетрадь продукта' }),
  Object.freeze({ id: 'numbered-index', title: 'Индекс с номерами' }),
  Object.freeze({ id: 'panorama-strip', title: 'Сквозная панорама' }),
  Object.freeze({ id: 'daily-editorial', title: 'Ежедневная газета' }),
  Object.freeze({ id: 'comparison-cards', title: 'Карточки сравнения' }),
  Object.freeze({ id: 'minimal-blank', title: 'Тихий минимализм' }),
  Object.freeze({ id: 'data-infographic', title: 'Инфографика данных' }),
]);

const ASPECT_DIMENSIONS = Object.freeze({
  '1:1': Object.freeze({ width: 1024, height: 1024, openai: '1024x1024', fal: 'square_hd' }),
  '4:5': Object.freeze({ width: 1080, height: 1350, openai: '1024x1536', fal: 'portrait_4_3' }),
  '3:2': Object.freeze({ width: 1200, height: 800, openai: '1536x1024', fal: 'landscape_4_3' }),
  '16:9': Object.freeze({ width: 1280, height: 720, openai: '1536x1024', fal: 'landscape_16_9' }),
  '9:16': Object.freeze({ width: 1080, height: 1920, openai: '1024x1536', fal: 'portrait_16_9' }),
});

const MANDATORY_NEGATIVE_PHOTO = Object.freeze([
  'plastic skin',
  'oversaturated HDR',
  'orange and teal cliché',
  'warped hands or fingers',
  'garbled text',
  'beauty-filter smoothing',
  'floating glowing orbs',
  'purple neon AI gradient',
  'fake shallow bokeh halo',
]);

const SLOP_PROMPT_RE = /\b(?:hdr|hyperrealistic|8k\s+octane|ultra\s+detailed|masterpiece|plastic\s+skin|orange\s+and\s+teal|neon\s+purple|glowing\s+orb|trending\s+on\s+artstation)\b/gi;

function yamlQuote(value) {
  return JSON.stringify(String(value ?? '').replace(/\r?\n/g, ' ').trim());
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
}

function findPhotoPreset(id) {
  return PHOTO_STYLE_PRESETS.find((p) => p.id === id) || PHOTO_STYLE_PRESETS[0];
}

function findSocialFormat(id) {
  return SOCIAL_FORMATS.find((f) => f.id === id) || SOCIAL_FORMATS[0];
}

function findCarouselParadigm(id) {
  return CAROUSEL_PARADIGMS_8.find((p) => p.id === id) || CAROUSEL_PARADIGMS_8[0];
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidHex(val) {
  return /^#[0-9a-f]{6}$/i.test(String(val || '').trim());
}

/**
 * Compiles a clean Prompt-as-Code YAML spec + safe argv/JSON payloads for 5 providers.
 */
export function compilePhotoPromptSpec({
  dna = null,
  subject = '',
  presetId = 'editorial-studio-key',
  aspect = '4:5',
  providerId = 'nano-banana',
  locale = 'ru',
  seed = '',
} = {}) {
  const cleanSubject = String(subject ?? '').replace(/\r?\n/g, ' ').trim().slice(0, 600);
  if (!cleanSubject) {
    return { ok: false, error: 'PHOTO_SUBJECT_REQUIRED' };
  }
  const preset = findPhotoPreset(presetId);
  const safeAspect = Object.hasOwn(ASPECT_DIMENSIONS, aspect) ? aspect : '4:5';
  const dims = ASPECT_DIMENSIONS[safeAspect];
  const surfaceHex = isValidHex(dna?.axes?.color?.surface_hex) ? dna.axes.color.surface_hex : '#F3F5F7';
  const inkHex = isValidHex(dna?.axes?.color?.ink_hex) ? dna.axes.color.ink_hex : '#11161C';
  const accentHex = isValidHex(dna?.axes?.color?.accent_hex) ? dna.axes.color.accent_hex : '#1E4E8C';
  const anchorHex = [surfaceHex, inkHex, accentHex];

  const warnings = [];
  const slopHits = cleanSubject.match(SLOP_PROMPT_RE);
  if (slopHits) {
    warnings.push({
      id: 'PHOTO-SLOP-TERM',
      message: `Найдены штампы нейрослопа в описании сцены: ${[...new Set(slopHits)].join(', ')}. Замените оптикой, светом и материалом.`,
    });
  }

  const seedHash = sha256Hex(`${cleanSubject}|${preset.id}|${safeAspect}|${seed}`);
  const numericSeed = parseInt(seedHash.slice(0, 8), 16) % 2_147_483_647;
  const stock = String(dna?.photo_direction?.film_color?.stock || preset.stock);

  const positivePrompt = [
    cleanSubject,
    `shot on ${preset.focalMm} lens at ${preset.aperture}`,
    preset.viewpoint,
    `lighting: ${preset.setup}, contrast ${preset.contrastRatio}, ${preset.kelvin}K`,
    `color science: ${stock}, palette anchors ${anchorHex.join(' ')}, organic grain ${preset.grainPct}%${preset.halation ? ', subtle halation' : ''}`,
    'preserve natural micro-texture, honest highlights below 2% clip, deliberate negative space for typography',
  ].join('; ');
  const negativeList = [...MANDATORY_NEGATIVE_PHOTO];
  const negativeJoined = negativeList.join(', ');

  const yamlLines = [
    'schema: design.photo_prompt.v1',
    `preset: ${yamlQuote(preset.id)}`,
    `subject: ${yamlQuote(cleanSubject)}`,
    `aspect: ${yamlQuote(safeAspect)}`,
    `seed: ${numericSeed}`,
    'optics:',
    `  focal_mm: ${yamlQuote(preset.focalMm)}`,
    `  aperture: ${yamlQuote(preset.aperture)}`,
    `  viewpoint: ${yamlQuote(preset.viewpoint)}`,
    'lighting:',
    `  setup: ${yamlQuote(preset.setup)}`,
    `  contrast_ratio: ${yamlQuote(preset.contrastRatio)}`,
    `  kelvin: ${preset.kelvin}`,
    'film_color:',
    `  stock: ${yamlQuote(stock)}`,
    `  grain_pct: ${preset.grainPct}`,
    `  halation: ${Boolean(preset.halation)}`,
    `  anchor_hex: [${anchorHex.map(yamlQuote).join(', ')}]`,
    '  max_highlight_clip_pct: 2',
    'composition:',
    `  width: ${dims.width}`,
    `  height: ${dims.height}`,
    '  rule: "rule-of-thirds-with-headline-negative-space"',
    'negative:',
    ...negativeList.map((n) => `  - ${yamlQuote(n)}`),
  ];

  const providerPayloads = {
    'nano-banana': {
      prompt: positivePrompt,
      negativePrompt: negativeJoined,
      aspectRatio: safeAspect,
    },
    'minimax-mmx': {
      command: 'mmx',
      argv: ['image', 'generate', '--prompt', positivePrompt, '--aspect-ratio', safeAspect],
      aspectRatio: safeAspect,
    },
    'openai-image': {
      model: 'gpt-image-1',
      prompt: `${positivePrompt}. Avoid: ${negativeJoined}.`,
      size: dims.openai,
      quality: 'high',
    },
    'flux-fal': {
      prompt: positivePrompt,
      negative_prompt: negativeJoined,
      image_size: dims.fal,
      seed: numericSeed,
    },
    'comfyui-local': {
      workflow_params: {
        positive: positivePrompt,
        negative: negativeJoined,
        width: dims.width,
        height: dims.height,
        steps: 28,
        cfg: 4.5,
        seed: numericSeed,
      },
    },
  };

  return {
    ok: true,
    schema_id: 'design.photo_prompt.v1',
    locale,
    selectedProvider: Object.hasOwn(providerPayloads, providerId) ? providerId : 'nano-banana',
    preset: { id: preset.id, title: preset.title },
    aspect: safeAspect,
    seed: numericSeed,
    optics: { focal_mm: preset.focalMm, aperture: preset.aperture, viewpoint: preset.viewpoint },
    lighting: { setup: preset.setup, contrast_ratio: preset.contrastRatio, kelvin: preset.kelvin },
    film_color: { stock, grain_pct: preset.grainPct, halation: Boolean(preset.halation), anchor_hex: anchorHex, max_highlight_clip_pct: 2 },
    negative: negativeList,
    positivePrompt,
    yamlSpec: yamlLines.join('\n'),
    providerPayloads,
    warnings,
  };
}

/**
 * Logo & SVG Craft Auditor: security + viewBox + 16px stroke + monochrome + squint simplicity.
 */
export function auditLogoSvgCraft(svgSource, { brandName = '' } = {}) {
  const raw = String(svgSource ?? '').trim();
  if (!raw || !/<svg\b/i.test(raw)) {
    return {
      ok: false,
      score: 0,
      grade: 'F',
      error: 'LOGO_SVG_REQUIRED',
      blockers: [{ id: 'LOGO-SVG-MISSING', message: 'Передайте корректный SVG-фрагмент с корневым элементом <svg>.' }],
      warnings: [],
    };
  }
  const blockers = [];
  const warnings = [];

  // Security checks (fail-closed: decode entities + allowlist tags/URI schemes)
  const decoded = raw
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16) || 32))
    .replace(/&#([0-9]+);?/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10) || 32))
    .replace(/&colon;/gi, ':');
  const ALLOWED_SVG_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line', 'defs', 'title', 'desc', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'fegaussianblur', 'filter']);
  const disallowedTags = [];
  for (const m of decoded.matchAll(/<\s*\/?\s*(?:[a-z0-9_-]+:)?([a-z0-9_-]+)/gi)) {
    const tag = m[1].toLowerCase();
    if (!ALLOWED_SVG_TAGS.has(tag)) disallowedTags.push(tag);
  }
  const hasEventHandler = /\bon[a-z]+\s*=/i.test(decoded);
  const hasBadScheme = /(?:javascript|vbscript|data)\s*:/i.test(decoded);
  const hasCssImport = /@import\b/i.test(decoded);
  const hasExternalRef = /(?:href|xlink:href|src)\s*=\s*['"]\s*(?:(?:https?:)?\/\/|\.\.?\/|\/)/i.test(decoded) || /url\(\s*['"]?\s*(?:(?:https?:)?\/\/|\.\.?\/|\/)/i.test(decoded);
  const hasXss = disallowedTags.length > 0 || hasEventHandler || hasBadScheme || hasCssImport;
  const securityOk = !hasXss && !hasExternalRef;
  if (hasXss) {
    blockers.push({ id: 'LOGO-SEC-XSS', message: `Обнаружен опасный элемент/обработчик/схема SVG${disallowedTags.length ? ` (${[...new Set(disallowedTags)].slice(0, 4).join(', ')})` : ''}.` });
  }
  if (hasExternalRef) {
    blockers.push({ id: 'LOGO-SEC-EXTERNAL', message: 'Внешние или относительные ссылки внутри SVG запрещены (только автономный вектор).' });
  }

  // viewBox check
  const vbMatch = /viewBox\s*=\s*['"]([^'"]+)['"]/i.exec(raw);
  let vbW = 0;
  let vbH = 0;
  let viewBoxOk = false;
  if (vbMatch) {
    const nums = vbMatch[1].trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      vbW = nums[2];
      vbH = nums[3];
      viewBoxOk = true;
    }
  }
  if (!viewBoxOk) {
    blockers.push({ id: 'LOGO-NO-VIEWBOX', message: 'Отсутствует или некорректен атрибут viewBox="x y w h" с положительными размерами.' });
  }

  // 16px scalability check (thin strokes vanish at favicon size)
  const maxDim = Math.max(vbW, vbH, 1);
  let thinStrokeCount = 0;
  for (const m of raw.matchAll(/stroke-width\s*=\s*['"]?([0-9]*\.?[0-9]+)/gi)) {
    const sw = Number(m[1]);
    if (viewBoxOk && Number.isFinite(sw) && sw > 0 && (sw / maxDim) < 0.025) {
      thinStrokeCount += 1;
    }
  }
  const scale16pxOk = thinStrokeCount === 0;
  if (!scale16pxOk) {
    warnings.push({ id: 'LOGO-16PX-THIN-STROKE', message: `Найдены слишком тонкие штрихи (${thinStrokeCount} шт., <2.5% от viewBox) — исчезнут на иконке 16px.` });
  }

  // Squint simplicity check
  const shapeCount = (raw.match(/<(?:path|rect|circle|ellipse|polygon|polyline|line)\b/gi) || []).length;
  const squintOk = shapeCount > 0 && shapeCount <= 18;
  if (shapeCount === 0) {
    blockers.push({ id: 'LOGO-EMPTY-SHAPES', message: 'В SVG нет векторных примитивов.' });
  } else if (shapeCount > 18) {
    warnings.push({ id: 'LOGO-SQUINT-COMPLEX', message: `Слишком много примитивов (${shapeCount}; цель для сильного логотипа — <= 18).` });
  }

  // Monochrome & gradient discipline check
  const colors = new Set();
  for (const m of raw.matchAll(/#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/gi)) {
    colors.add(m[0].toLowerCase());
  }
  for (const m of raw.matchAll(/\brgba?\([^)]+\)/gi)) {
    colors.add(m[0].toLowerCase().replace(/\s+/g, ''));
  }
  const hasGradientOrBlur = /<(?:linearGradient|radialGradient|feGaussianBlur)\b/i.test(raw);
  const monochromeOk = colors.size <= 3 && !hasGradientOrBlur;
  if (colors.size > 3) {
    warnings.push({ id: 'LOGO-COLOR-COUNT', message: `Используется ${colors.size} цветов (рекомендуется <= 3 для устойчивости логотипа).` });
  }
  if (hasGradientOrBlur) {
    warnings.push({ id: 'LOGO-MONO-GRADIENT', message: 'Градиенты/блюр в базовом мастере логотипа ломают монохром и тиснение; подготовьте плоскую версию.' });
  }

  const penalty = Math.min(100, blockers.length * 30 + warnings.length * 10);
  const score = Math.max(0, 100 - penalty);
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';
  return {
    ok: blockers.length === 0,
    score,
    grade,
    brandName: String(brandName || '').slice(0, 80),
    metrics: {
      viewBox: viewBoxOk ? `${vbW}x${vbH}` : 'invalid',
      shapeCount,
      colorCount: colors.size,
      thinStrokeCount,
      hasGradientOrBlur,
    },
    checks: {
      security: securityOk,
      viewBox: viewBoxOk,
      scale16px: scale16pxOk,
      monochrome: monochromeOk,
      squintSimplicity: squintOk,
    },
    blockers,
    warnings,
  };
}

function countWords(text) {
  const t = String(text ?? '').trim();
  return t ? t.split(/\s+/).filter(Boolean).length : 0;
}

function overlapsRect(a, b) {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

/**
 * Validates a multi-slide social / App Store / deck pack against safe-zones, seams, CTA contrast & copy-lint.
 */
export function validateSocialSlidePack({ formatId = 'ig_carousel', paradigmId = 'specimen-journal', slides = [], palette = {}, locale = 'ru' } = {}) {
  const format = findSocialFormat(formatId);
  const paradigm = findCarouselParadigm(paradigmId);
  const list = Array.isArray(slides) ? slides : [];
  const blockers = [];
  const warnings = [];

  if (list.length < 1 || list.length > 12) {
    blockers.push({ id: 'SOC-SLIDE-COUNT', message: `Допустимо от 1 до 12 слайдов (получено ${list.length}).` });
  }

  const ctaBg = isValidHex(palette?.accentHex) ? palette.accentHex : '#1E4E8C';
  const ctaFg = isValidHex(palette?.ctaFgHex) ? palette.ctaFgHex : '#FFFFFF';
  const ctaContrast = Math.round(contrastRatio(ctaFg, ctaBg) * 100) / 100;
  if (ctaContrast < 4.5) {
    blockers.push({ id: 'SOC-CTA-CONTRAST', message: `Контраст CTA (${ctaContrast}:1) ниже обязательного порога WCAG 4.5:1.` });
  }

  list.forEach((sl, idx) => {
    const num = idx + 1;
    const headline = String(sl?.headline ?? '').trim();
    const body = String(sl?.body ?? '').trim();
    if (!headline) {
      blockers.push({ id: 'SOC-EMPTY-HEADLINE', slide: num, message: `Слайд ${num}: пустой заголовок.` });
      return;
    }
    const hWords = countWords(headline);
    const bWords = countWords(body);
    if (hWords > format.maxHeadlineWords) {
      warnings.push({ id: 'SOC-WORD-OVERFLOW', slide: num, message: `Слайд ${num}: заголовок ${hWords} слов (бюджет формата ${format.id}: ${format.maxHeadlineWords}).` });
    }
    if (bWords > format.maxBodyWords) {
      warnings.push({ id: 'SOC-BODY-OVERFLOW', slide: num, message: `Слайд ${num}: текст ${bWords} слов (бюджет формата ${format.id}: ${format.maxBodyWords}).` });
    }

    const copyCheck = lintCopyAndTypography(headline, { locale, role: 'headline' });
    if (copyCheck.findings.some((f) => f.id === 'COPY-BUZZWORD' || f.id === 'COPY-FAKE-PROOF')) {
      warnings.push({ id: 'SOC-COPY-SLOP', slide: num, message: `Слайд ${num}: обнаружен AI-штамп или фейковое доказательство в заголовке.` });
    }

    // Panorama seam check
    const seamSafe = Number(format.safeZone?.seamSafePx || 0);
    if (sl?.crossesSeam === true) {
      blockers.push({ id: 'SOC-SEAM-CROSS', slide: num, message: `Слайд ${num}: текст/объект пересекает шов панорамы.` });
    }
    const box = sl?.box;
    if (box && typeof box === 'object') {
      const bx = Number(box.x);
      const by = Number(box.y);
      const bw = Number(box.w);
      const bh = Number(box.h);
      if (![bx, by, bw, bh].every(Number.isFinite) || bw <= 0 || bh <= 0) {
        blockers.push({ id: 'SOC-SAFEZONE-OVERLAP', slide: num, message: `Слайд ${num}: некорректная геометрия box (нечисловые или отрицательные размеры).` });
      } else {
        if (bx < format.safeZone.leftPx || by < format.safeZone.topPx || (bx + bw) > (format.width - format.safeZone.rightPx) || (by + bh) > (format.height - format.safeZone.bottomPx)) {
          blockers.push({ id: 'SOC-SAFEZONE-OVERLAP', slide: num, message: `Слайд ${num}: элемент выходит за платформенную safe-zone (${format.width}×${format.height}).` });
        }
        if (seamSafe > 0 && ((bx < seamSafe) || (bx + bw) > (format.width - seamSafe))) {
          blockers.push({ id: 'SOC-SEAM-CROSS', slide: num, message: `Слайд ${num}: элемент заходит в охранный буфер шва панорамы (${seamSafe}px).` });
        }
        if (format.safeZone?.timestampSafeW && format.safeZone?.timestampSafeH) {
          const tsRect = {
            x: format.width - format.safeZone.timestampSafeW,
            y: format.height - format.safeZone.timestampSafeH,
            w: format.safeZone.timestampSafeW,
            h: format.safeZone.timestampSafeH,
          };
          if (overlapsRect({ x: bx, y: by, w: bw, h: bh }, tsRect)) {
            blockers.push({ id: 'SOC-SAFEZONE-OVERLAP', slide: num, message: `Слайд ${num}: перекрытие зоны таймкода YouTube в правом нижнем углу.` });
          }
        }
      }
    }
  });

  const penalty = Math.min(100, blockers.length * 25 + warnings.length * 8);
  const score = Math.max(0, 100 - penalty);
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';
  return {
    ok: blockers.length === 0,
    score,
    grade,
    formatId: format.id,
    paradigmId: paradigm.id,
    ctaContrast,
    blockers,
    warnings,
  };
}

function buildSlidePackHtml({ format, paradigm, palette, slides }) {
  const safeFont = String(palette.displayFont || 'Golos Text').replace(/[^a-zA-Z0-9\s-]/g, '');
  const slideCards = slides.map((sl, idx) => `
    <section class="df-slide" data-role="${escapeHtml(sl.role)}" data-slide="${idx + 1}">
      <div class="df-slide-meta">${escapeHtml(paradigm.id)} · ${idx + 1}/${slides.length}</div>
      <h1>${escapeHtml(sl.headline)}</h1>
      ${sl.body ? `<p>${escapeHtml(sl.body)}</p>` : ''}
      ${sl.ctaLabel ? `<a class="df-slide-cta" href="#action">${escapeHtml(sl.ctaLabel)}</a>` : ''}
    </section>
  `).join('\n');

  return [
    '<!doctype html>',
    '<html lang="ru">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(format.title)}</title>`,
    '<style>',
    `:root { --bg: ${palette.surfaceHex}; --ink: ${palette.inkHex}; --accent: ${palette.accentHex}; --cta-fg: ${palette.ctaFgHex}; --font: "${safeFont}", sans-serif; }`,
    '* { box-sizing: border-box; }',
    'body { margin: 0; font-family: var(--font); background: var(--bg); color: var(--ink); padding: 24px; }',
    '.df-pack { display: grid; gap: 24px; max-width: 720px; margin: 0 auto; }',
    '.df-slide { border: 1px solid currentColor; padding: 32px; background: var(--bg); }',
    '.df-slide-meta { font-size: 12px; opacity: 0.72; margin-bottom: 12px; }',
    'h1 { font-size: 36px; line-height: 1.1; margin: 0 0 16px; }',
    'p { font-size: 18px; line-height: 1.45; margin: 0 0 20px; }',
    '.df-slide-cta { display: inline-block; background: var(--accent); color: var(--cta-fg); padding: 12px 20px; text-decoration: none; font-weight: 600; min-height: 44px; }',
    '.df-slide-cta:focus { outline: 2px solid var(--ink); outline-offset: 2px; }',
    '</style>',
    '</head>',
    `<body><main class="df-pack">${slideCards}</main></body>`,
    '</html>',
  ].join('\n');
}

/**
 * Builds a complete Social / App Store / Deck slide pack inheriting Visual DNA.
 */
export function buildSocialSlidePack({
  dna = null,
  formatId = 'ig_carousel',
  paradigmId = 'specimen-journal',
  title = '',
  slides = [],
  locale = 'ru',
} = {}) {
  const format = findSocialFormat(formatId);
  const paradigm = findCarouselParadigm(paradigmId);
  const surfaceHex = isValidHex(dna?.axes?.color?.surface_hex) ? dna.axes.color.surface_hex : '#F3F5F7';
  const inkHex = isValidHex(dna?.axes?.color?.ink_hex) ? dna.axes.color.ink_hex : '#11161C';
  const accentHex = isValidHex(dna?.axes?.color?.accent_hex) ? dna.axes.color.accent_hex : '#1E4E8C';
  const ctaFgHex = contrastRatio('#FFFFFF', accentHex) >= contrastRatio('#0B0D10', accentHex) ? '#FFFFFF' : '#0B0D10';
  const displayFont = String(dna?.axes?.typography?.display_family || 'Golos Text');
  const palette = { surfaceHex, inkHex, accentHex, ctaFgHex, displayFont };

  const cleanTitle = String(title || '').trim() || 'Новый визуальный пакет';
  const rawSlides = Array.isArray(slides) && slides.length > 0
    ? slides
    : [
      { role: 'hook', headline: cleanTitle, body: 'Главная мысль первого экрана без воды.' },
      { role: 'evidence', headline: 'Один экран — один факт', body: 'Покажите результат, схему или живой кадр продукта.' },
      { role: 'cta', headline: 'Запустить проект', body: 'Выберите формат и сохраните бренд-пакет.', ctaLabel: 'Открыть студию' },
    ];
  const normalizedSlides = rawSlides.map((sl, idx) => ({
    index: idx + 1,
    role: String(sl?.role || (idx === 0 ? 'hook' : (idx === rawSlides.length - 1 ? 'cta' : 'evidence'))).slice(0, 24),
    headline: String(sl?.headline ?? '').trim(),
    body: String(sl?.body ?? '').trim(),
    ctaLabel: String(sl?.ctaLabel ?? '').trim(),
    crossesSeam: Boolean(sl?.crossesSeam),
    box: sl?.box && typeof sl.box === 'object' ? sl.box : null,
  }));

  const validation = validateSocialSlidePack({ formatId: format.id, paradigmId: paradigm.id, slides: normalizedSlides, palette, locale });
  const htmlPreview = buildSlidePackHtml({ format, paradigm, palette, slides: normalizedSlides });
  const exportManifest = {
    schema_id: 'design.social_pack.v1',
    formatId: format.id,
    paradigmId: paradigm.id,
    dimensions: { width: format.width, height: format.height, aspect: format.aspect },
    safeZone: format.safeZone,
    slideCount: normalizedSlides.length,
    palette,
    packHash: sha256Hex(htmlPreview),
  };

  return {
    ok: validation.ok,
    schema_id: 'design.social_pack.v1',
    format,
    paradigm,
    palette,
    slides: normalizedSlides,
    validation,
    htmlPreview,
    exportManifest,
  };
}
