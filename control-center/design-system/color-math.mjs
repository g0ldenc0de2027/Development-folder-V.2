/**
 * Pure CSS Color 4 / WCAG 2.2 (0.04045 unrounded) / clean-room APCA Lc math.
 * Zero external dependencies.
 */

function assertFiniteNumbers(name, values) {
  for (const v of values) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new RangeError(`${name}_NON_FINITE:${String(v)}`);
    }
  }
}

const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v)));

export function linearToSrgbChannel(v) {
  assertFiniteNumbers('linearToSrgbChannel', [v]);
  const clamped = Math.min(1, Math.max(0, v));
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * (clamped ** (1 / 2.4)) - 0.055;
}

export function oklchToLinearSrgb(L, C, H) {
  assertFiniteNumbers('oklchToLinearSrgb', [L, C, H]);
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function isWithinSrgbGamut(L, C, H) {
  const [r, g, b] = oklchToLinearSrgb(L, C, H);
  const eps = 0.0005;
  return r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;
}

/**
 * Perceptual chroma binary-search gamut mapping into sRGB (CSS Color 4 style).
 */
export function oklchToSrgbGamutMapped(L, C, H) {
  assertFiniteNumbers('oklchToSrgbGamutMapped', [L, C, H]);
  if (C <= 0.0001 || isWithinSrgbGamut(L, C, H)) {
    return oklchToLinearSrgb(L, Math.max(0, C), H).map(linearToSrgbChannel);
  }
  let lo = 0;
  let hi = C;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (isWithinSrgbGamut(L, mid, H)) lo = mid;
    else hi = mid;
  }
  return oklchToLinearSrgb(L, lo, H).map(linearToSrgbChannel);
}

export function oklchToSrgb(L, C, H) {
  return oklchToLinearSrgb(L, C, H).map(linearToSrgbChannel);
}

export function srgbToHex(rgb) {
  if (!Array.isArray(rgb) || rgb.length < 3) {
    throw new TypeError('srgbToHex_REQUIRES_RGB_ARRAY');
  }
  assertFiniteNumbers('srgbToHex', rgb.slice(0, 3));
  const [r, g, b] = rgb;
  const f = (v) => clampByte(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${f(r)}${f(g)}${f(b)}`.toUpperCase();
}

export function parseColorRgba(input) {
  const raw = String(input || '').trim();
  const hex6 = /^#([0-9a-f]{6})$/i.exec(raw);
  if (hex6) {
    const n = parseInt(hex6[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const hex8 = /^#([0-9a-f]{8})$/i.exec(raw);
  if (hex8) {
    const n = parseInt(hex8[1], 16);
    return [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, (n & 255) / 255];
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(raw);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((ch) => parseInt(ch + ch, 16));
    return [r, g, b, 1];
  }
  const hex4 = /^#([0-9a-f]{4})$/i.exec(raw);
  if (hex4) {
    const [r, g, b, a] = hex4[1].split('').map((ch) => parseInt(ch + ch, 16));
    return [r, g, b, a / 255];
  }
  const rgba = /^rgba?\(\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*[,\s]\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*[,\s]\s*([+-]?(?:\d+\.?\d*|\.\d+))(?:\s*[,/]\s*([+-]?(?:\d+\.?\d*|\.\d+)%?))?\s*\)$/i.exec(raw);
  if (rgba) {
    let alpha = 1;
    if (rgba[4] !== undefined) {
      alpha = rgba[4].endsWith('%') ? parseFloat(rgba[4]) / 100 : parseFloat(rgba[4]);
    }
    const channels = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
    assertFiniteNumbers('parseColorRgba', [...channels, alpha]);
    return [...channels.map(clampByte), Math.min(1, Math.max(0, alpha))];
  }
  throw new Error(`INVALID_COLOR:${input}`);
}

export function hexToRgb(hex) {
  const [r, g, b] = parseColorRgba(hex);
  return [r, g, b];
}

export function compositeOver(fgInput, bgInput) {
  const [fr, fg, fb, fa] = Array.isArray(fgInput)
    ? (fgInput.length === 4 ? fgInput : [fgInput[0], fgInput[1], fgInput[2], 1])
    : parseColorRgba(fgInput);
  const [br, bg, bb] = Array.isArray(bgInput) ? bgInput : parseColorRgba(bgInput);
  assertFiniteNumbers('compositeOver', [fr, fg, fb, fa, br, bg, bb]);
  const a = Math.min(1, Math.max(0, fa));
  const inv = 1 - a;
  return [
    clampByte(fr * a + br * inv),
    clampByte(fg * a + bg * inv),
    clampByte(fb * a + bb * inv),
  ];
}

export function relLuminance([r, g, b]) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * Exact WCAG 2.2 contrast ratio (unrounded for strict threshold comparison).
 */
export function contrastRatio(fgInput, bgInput) {
  const bgRgb = Array.isArray(bgInput) ? bgInput.slice(0, 3) : parseColorRgba(bgInput).slice(0, 3);
  const fgRgba = Array.isArray(fgInput) ? fgInput : parseColorRgba(fgInput);
  const fgRgb = (fgRgba[3] ?? 1) < 1 ? compositeOver(fgRgba, bgRgb) : fgRgba.slice(0, 3);
  const l1 = relLuminance(fgRgb);
  const l2 = relLuminance(bgRgb);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Clean-room SAPC / APCA-W3 Lc perceptual contrast (0.0.98G-4g constants).
 */
export function apcaContrastLc(fgInput, bgInput) {
  const bgRgb = Array.isArray(bgInput) ? bgInput.slice(0, 3) : parseColorRgba(bgInput).slice(0, 3);
  const fgRgba = Array.isArray(fgInput) ? fgInput : parseColorRgba(fgInput);
  const fgRgb = (fgRgba[3] ?? 1) < 1 ? compositeOver(fgRgba, bgRgb) : fgRgba.slice(0, 3);

  const lum = ([r, g, b]) =>
    0.2126729 * ((r / 255) ** 2.4) +
    0.7151522 * ((g / 255) ** 2.4) +
    0.0721750 * ((b / 255) ** 2.4);

  const softClamp = (y) => (y >= 0.022 ? y : y + ((0.022 - y) ** 1.414));
  const txtY = softClamp(lum(fgRgb));
  const bgY = softClamp(lum(bgRgb));

  if (Math.abs(bgY - txtY) < 0.0005) return 0;

  let sapc = 0;
  if (bgY > txtY) {
    sapc = ((bgY ** 0.56) - (txtY ** 0.57)) * 1.14;
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  }
  sapc = ((bgY ** 0.65) - (txtY ** 0.62)) * 1.14;
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
}
