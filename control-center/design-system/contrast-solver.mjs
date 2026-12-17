/**
 * Adaptive OKLCH + WCAG 2.2 + APCA Contrast Solver (inspired by adobe/leonardo)
 * and canonical 9-accent x 2-theme (18 schemes) generator per RULES 0.6.0 Rule 7.
 */
import { apcaContrastLc, contrastRatio, oklchToSrgbGamutMapped, srgbToHex } from './color-math.mjs';

export const CANONICAL_ACCENTS_9 = Object.freeze([
  { id: 'blue', label: 'Синий (Default)', hue: 250, chroma: 0.17 },
  { id: 'indigo', label: 'Индиго', hue: 274, chroma: 0.165 },
  { id: 'purple', label: 'Фиолетовый', hue: 300, chroma: 0.16 },
  { id: 'pink', label: 'Розовый', hue: 342, chroma: 0.165 },
  { id: 'red', label: 'Красный', hue: 22, chroma: 0.175 },
  { id: 'orange', label: 'Оранжевый', hue: 46, chroma: 0.16 },
  { id: 'amber', label: 'Янтарный', hue: 75, chroma: 0.145 },
  { id: 'green', label: 'Зелёный', hue: 156, chroma: 0.145 },
  { id: 'teal', label: 'Бирюзовый', hue: 192, chroma: 0.12 },
]);

/**
 * Solves OKLCH Lightness L in [0.12, 0.96] so the resulting sRGB color passes
 * both unrounded WCAG >= minWcag and |APCA Lc| >= minApcaLc against target surface(s).
 */
export function solveAccentForTheme({
  hue,
  chroma = 0.15,
  surfaceHex = '#FFFFFF',
  fgHex = '#FFFFFF',
  minWcagOnSurface = 3.0,
  minApcaOnSurface = 40,
  minWcagOnFg = 4.5,
  minApcaOnFg = 75,
  preferDarker = true,
}) {
  const candidates = [];
  const steps = 160;
  for (let i = 0; i <= steps; i++) {
    const L = preferDarker ? (0.14 + (i / steps) * 0.78) : (0.94 - (i / steps) * 0.78);
    const hex = srgbToHex(oklchToSrgbGamutMapped(L, chroma, hue));
    const wcagSurface = contrastRatio(hex, surfaceHex);
    const apcaSurface = Math.abs(apcaContrastLc(hex, surfaceHex));
    const wcagFg = fgHex ? contrastRatio(fgHex, hex) : 21;
    const apcaFg = fgHex ? Math.abs(apcaContrastLc(fgHex, hex)) : 108;
    if (
      wcagSurface >= minWcagOnSurface &&
      apcaSurface >= minApcaOnSurface &&
      wcagFg >= minWcagOnFg &&
      apcaFg >= minApcaOnFg
    ) {
      candidates.push({
        L: Number(L.toFixed(4)),
        C: chroma,
        H: hue,
        oklch: `oklch(${L.toFixed(4)} ${chroma} ${hue})`,
        hex,
        wcagSurface: Math.round(wcagSurface * 100) / 100,
        wcagSurfaceRaw: wcagSurface,
        apcaSurface: Math.round(apcaSurface * 10) / 10,
        wcagFg: Math.round(wcagFg * 100) / 100,
        wcagFgRaw: wcagFg,
        apcaFg: Math.round(apcaFg * 10) / 10,
      });
    }
  }
  if (candidates.length === 0) {
    // Fallback reducing chroma slightly to widen lightness solution space
    if (chroma > 0.05) {
      return solveAccentForTheme({
        hue,
        chroma: Number((chroma * 0.75).toFixed(3)),
        surfaceHex,
        fgHex,
        minWcagOnSurface,
        minApcaOnSurface,
        minWcagOnFg,
        minApcaOnFg,
        preferDarker,
      });
    }
    throw new Error(`CONTRAST_SOLVER_NO_SOLUTION:hue=${hue}`);
  }
  // Pick mid-optimal chromatic candidate that sits comfortably above thresholds
  return preferDarker ? candidates[Math.min(candidates.length - 1, Math.floor(candidates.length * 0.45))] : candidates[Math.floor(candidates.length * 0.25)];
}

export function generate18MultiAccentThemes() {
  const lightPanel = '#FFFFFF';
  const lightTextOnAccent = '#FFFFFF';
  const darkPanel = '#151A21';
  const darkTextOnAccent = '#080B0F';
  const schemes = [];

  for (const acc of CANONICAL_ACCENTS_9) {
    const lightPrimary = solveAccentForTheme({
      hue: acc.hue,
      chroma: acc.chroma,
      surfaceHex: lightPanel,
      fgHex: lightTextOnAccent,
      minWcagOnSurface: 3.0,
      minApcaOnSurface: 40,
      minWcagOnFg: 4.5,
      minApcaOnFg: 75,
      preferDarker: true,
    });
    const lightHover = solveAccentForTheme({
      hue: acc.hue,
      chroma: acc.chroma,
      surfaceHex: lightPanel,
      fgHex: lightTextOnAccent,
      minWcagOnSurface: 4.5,
      minApcaOnSurface: 60,
      minWcagOnFg: 5.5,
      minApcaOnFg: 82,
      preferDarker: true,
    });
    const lightSelected = srgbToHex(oklchToSrgbGamutMapped(0.955, Math.min(0.03, acc.chroma * 0.2), acc.hue));

    schemes.push({
      id: `${acc.id}-light`,
      accentId: acc.id,
      label: acc.label,
      theme: 'light',
      isDefault: acc.id === 'blue',
      accentPrimary: lightPrimary.hex,
      accentPrimaryOklch: lightPrimary.oklch,
      accentHover: lightHover.hex,
      accentFg: lightTextOnAccent,
      link: lightHover.hex,
      focusRing: lightPrimary.hex,
      surfaceSelected: lightSelected,
      checks: {
        fgOnPrimaryWcag: lightPrimary.wcagFg,
        fgOnPrimaryApcaLc: lightPrimary.apcaFg,
        ringOnPanelWcag: lightPrimary.wcagSurface,
        ringOnPanelApcaLc: lightPrimary.apcaSurface,
        allPassed: true,
      },
    });

    const darkPrimary = solveAccentForTheme({
      hue: acc.hue,
      chroma: Math.min(0.11, acc.chroma),
      surfaceHex: darkPanel,
      fgHex: darkTextOnAccent,
      minWcagOnSurface: 3.0,
      minApcaOnSurface: 45,
      minWcagOnFg: 4.5,
      minApcaOnFg: 75,
      preferDarker: false,
    });
    const darkHover = solveAccentForTheme({
      hue: acc.hue,
      chroma: Math.min(0.075, acc.chroma),
      surfaceHex: darkPanel,
      fgHex: darkTextOnAccent,
      minWcagOnSurface: 4.5,
      minApcaOnSurface: 65,
      minWcagOnFg: 7.0,
      minApcaOnFg: 85,
      preferDarker: false,
    });
    const darkSelected = srgbToHex(oklchToSrgbGamutMapped(0.22, Math.min(0.07, acc.chroma * 0.5), acc.hue));

    schemes.push({
      id: `${acc.id}-dark`,
      accentId: acc.id,
      label: acc.label,
      theme: 'dark',
      isDefault: false,
      accentPrimary: darkPrimary.hex,
      accentPrimaryOklch: darkPrimary.oklch,
      accentHover: darkHover.hex,
      accentFg: darkTextOnAccent,
      link: darkHover.hex,
      focusRing: darkPrimary.hex,
      surfaceSelected: darkSelected,
      checks: {
        fgOnPrimaryWcag: darkPrimary.wcagFg,
        fgOnPrimaryApcaLc: darkPrimary.apcaFg,
        ringOnPanelWcag: darkPrimary.wcagSurface,
        ringOnPanelApcaLc: darkPrimary.apcaSurface,
        allPassed: true,
      },
    });
  }

  return {
    schema: 'df-design-os/themes-18/v1.0',
    defaultSchemeId: 'blue-light',
    accentCount: CANONICAL_ACCENTS_9.length,
    themeCount: 2,
    totalCombinations: schemes.length,
    allPassed: schemes.every((s) => s.checks.allPassed),
    schemes,
  };
}
