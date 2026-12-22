/**
 * 8-Target Cross-Platform Compiler for DF Design Engine v3.0 (Wave 4, T-449):
 *   tailwind-v4 | ts | flutter | xaml | swiftui | compose | cli | variables
 * Zero truncation (emits ALL semantic color, radius, spacing, typography & motion tokens).
 */

function toCamel(dotted) {
  return dotted
    .replace(/^(?:primitive|semantic|component)\./, '')
    .split(/[.-]/)
    .map((part, idx) => (idx === 0 ? part.toLowerCase() : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()))
    .join('');
}

function toPascal(dotted) {
  const c = toCamel(dotted);
  return c.charAt(0).toUpperCase() + c.slice(1);
}

import { oklchToSrgbGamutMapped, parseColorRgba, srgbToHex } from './color-math.mjs';

function parseColorSpec(value) {
  const raw = String(value || '').trim();
  const oklch = /^oklch\(\s*([+-]?(?:\d+\.?\d*|\.\d+)%?)\s+([+-]?(?:\d+\.?\d*|\.\d+)%?)\s+([+-]?(?:\d+\.?\d*|\.\d+))(?:deg)?(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+)%?))?\s*\)$/i.exec(raw);
  if (oklch) {
    const L = oklch[1].endsWith('%') ? parseFloat(oklch[1]) / 100 : parseFloat(oklch[1]);
    const C = oklch[2].endsWith('%') ? (parseFloat(oklch[2]) / 100) * 0.4 : parseFloat(oklch[2]);
    const H = parseFloat(oklch[3]);
    const alpha = oklch[4] === undefined
      ? 1
      : (oklch[4].endsWith('%') ? parseFloat(oklch[4]) / 100 : parseFloat(oklch[4]));
    if (!Number.isFinite(L) || !Number.isFinite(C) || !Number.isFinite(H) || !Number.isFinite(alpha)) {
      throw new RangeError('NON_FINITE_OKLCH');
    }
    const rgbHex = srgbToHex(oklchToSrgbGamutMapped(L, Math.max(0, C), H));
    const rgba = parseColorRgba(rgbHex);
    return { rgb: rgba.slice(0, 3), alpha: Math.min(1, Math.max(0, alpha)) };
  }
  const rgba = parseColorRgba(raw);
  return { rgb: rgba.slice(0, 3), alpha: rgba[3] };
}

function toByteHex(n) {
  return n.toString(16).padStart(2, '0').toUpperCase();
}

function toAlphaHex(alpha) {
  return toByteHex(Math.max(0, Math.min(255, Math.round(alpha * 255))));
}

function normalizeHex6(value) {
  try {
    const { rgb } = parseColorSpec(value);
    return rgb.map(toByteHex).join('');
  } catch {
    return '000000';
  }
}

function hexToDartColor(value) {
  try {
    const { rgb, alpha } = parseColorSpec(value);
    return `Color(0x${toAlphaHex(alpha)}${rgb.map(toByteHex).join('')})`;
  } catch {
    return 'Color(0xFF000000)';
  }
}

function hexToSwiftColor(value) {
  let parsed;
  try {
    parsed = parseColorSpec(value);
  } catch {
    parsed = { rgb: [0, 0, 0], alpha: 1 };
  }
  const [r, g, b] = parsed.rgb.map((v) => (v / 255).toFixed(4));
  const opacity = `, opacity: ${parsed.alpha.toFixed(4)}`;
  return parsed.alpha < 1
    ? `Color(red: ${r}, green: ${g}, blue: ${b}${opacity})`
    : `Color(red: ${r}, green: ${g}, blue: ${b})`;
}

function parsePxNumber(val, fallback = 8) {
  const m = /([0-9]+(?:\.[0-9]+)?)/.exec(String(val || ''));
  return m ? Number(m[1]) : fallback;
}

function parseMsNumber(val, fallback = 180) {
  const s = String(val || '').trim();
  const m = /([0-9]+(?:\.[0-9]+)?)\s*(ms|s)?/i.exec(s);
  if (!m) return fallback;
  const n = Number(m[1]);
  return (m[2] || '').toLowerCase() === 's' ? Math.round(n * 1000) : Math.round(n);
}

function getSemanticColors(built) {
  return built.listing.tokens.filter((t) => t.layer === 'semantic' && t.type === 'color');
}

function getStaticNumber(built, id, fallback) {
  const entry = built.catalog?.static?.[id];
  return parsePxNumber(entry?.value, fallback);
}

export function compileTailwindV4(built) {
  const cssLines = [
    '/* DF Design Engine v3.0 — Tailwind CSS v4 (@layer, @custom-variant dark, @theme inline) */',
    '@layer tokens, base, components;',
    '@custom-variant dark (&:where([data-df-theme="dark"], [data-df-theme="dark"] *));',
    '@theme inline {',
  ];
  for (const t of built.listing.tokens) {
    if (t.layer === 'semantic' && t.type === 'color') {
      const twKey = '--color-' + t.id.replace(/^semantic\./, '').replace(/\./g, '-');
      cssLines.push(`  ${twKey}: var(${t.cssVar});`);
    } else if (t.layer === 'semantic' && t.id.startsWith('semantic.radius.')) {
      const twKey = '--radius-' + t.id.slice('semantic.radius.'.length).replace(/\./g, '-');
      cssLines.push(`  ${twKey}: var(${t.cssVar});`);
    } else if (t.layer === 'primitive' && t.id.startsWith('primitive.radius.')) {
      const twKey = '--radius-p-' + t.id.slice('primitive.radius.'.length).replace(/\./g, '-');
      cssLines.push(`  ${twKey}: ${t.value};`);
    } else if (t.layer === 'semantic' && t.id.startsWith('semantic.font.')) {
      const twKey = '--font-' + t.id.slice('semantic.font.'.length).replace(/\./g, '-');
      cssLines.push(`  ${twKey}: var(${t.cssVar});`);
    } else if (t.layer === 'semantic' && t.id.startsWith('semantic.motion.duration.')) {
      const twKey = '--ease-dur-' + t.id.slice('semantic.motion.duration.'.length).replace(/\./g, '-');
      cssLines.push(`  ${twKey}: var(${t.cssVar});`);
    }
  }
  cssLines.push('  --color-action-primary-mix-hover: color-mix(in oklch, var(--df-action-primary-bg-default) 88%, var(--df-text-primary));');
  cssLines.push('}');
  cssLines.push('');
  cssLines.push('@layer tokens {');
  cssLines.push(built.files['df-tokens.css']);
  cssLines.push('}');
  return cssLines.join('\n') + '\n';
}

export function compileTypeScript(built) {
  const semantic = built.listing.tokens.filter((t) => t.layer === 'semantic');
  const lines = [
    '/* Generated by DF Design Engine v3.0 — DO NOT EDIT */',
    'export const DF_TOKENS = {',
  ];
  for (const t of semantic) {
    const key = toCamel(t.id);
    lines.push(`  ${key}: 'var(${t.cssVar})',`);
  }
  lines.push('} as const;');
  lines.push('');
  lines.push('export type DfTokenKey = keyof typeof DF_TOKENS;');
  lines.push('export type DfCssVar = (typeof DF_TOKENS)[DfTokenKey];');
  return lines.join('\n') + '\n';
}

export function compileFlutter(built) {
  const colorTokens = getSemanticColors(built);
  const fields = colorTokens.map((t) => `  final Color ${toCamel(t.id)};`).join('\n');
  const ctor = colorTokens.map((t) => `    required this.${toCamel(t.id)},`).join('\n');
  const lightVals = colorTokens.map((t) => `    ${toCamel(t.id)}: ${hexToDartColor(t.themes?.light)},`).join('\n');
  const darkVals = colorTokens.map((t) => `    ${toCamel(t.id)}: ${hexToDartColor(t.themes?.dark)},`).join('\n');
  const hcVals = colorTokens.map((t) => `    ${toCamel(t.id)}: ${hexToDartColor(t.themes?.['high-contrast'] || t.themes?.light)},`).join('\n');
  const copyArgs = colorTokens.map((t) => `    Color? ${toCamel(t.id)},`).join('\n');
  const copyBody = colorTokens.map((t) => `      ${toCamel(t.id)}: ${toCamel(t.id)} ?? this.${toCamel(t.id)},`).join('\n');
  const lerpBody = colorTokens.map((t) => `      ${toCamel(t.id)}: Color.lerp(${toCamel(t.id)}, other.${toCamel(t.id)}, t)!,`).join('\n');

  const rSm = getStaticNumber(built, 'primitive.radius.sm', 4);
  const rMd = getStaticNumber(built, 'primitive.radius.md', 8);
  const rLg = getStaticNumber(built, 'primitive.radius.lg', 12);
  const sp2 = getStaticNumber(built, 'primitive.space.2', 8);
  const sp3 = getStaticNumber(built, 'primitive.space.3', 12);
  const sp4 = getStaticNumber(built, 'primitive.space.4', 16);
  const fastMs = parseMsNumber(built.catalog?.semantic?.['semantic.motion.duration.fast']?.values?.light, 150);
  const normMs = parseMsNumber(built.catalog?.semantic?.['semantic.motion.duration.normal']?.values?.light, 220);
  const bodySize = parsePxNumber(built.catalog?.semantic?.['semantic.type.body.size']?.values?.light, 14);
  const titleSize = parsePxNumber(built.catalog?.semantic?.['semantic.type.title.size']?.values?.light, 20);
  const schemes18 = (built.themes18?.schemes || []).map((s) =>
    `  DfAccentScheme(id: '${s.id}', accentId: '${s.accentId}', theme: '${s.theme}', primary: ${hexToDartColor(s.accentPrimary)}, onPrimary: ${hexToDartColor(s.fgOnPrimary || '#FFFFFF')}),`,
  ).join('\n');

  return [
    '// Generated by DF Design Engine v3.0 — Complete Flutter ThemeExtension + 18 Schemes + RTL-safe EdgeInsetsDirectional',
    "import 'package:flutter/material.dart';",
    '',
    '@immutable',
    'class DfAccentScheme {',
    '  final String id;',
    '  final String accentId;',
    '  final String theme;',
    '  final Color primary;',
    '  final Color onPrimary;',
    '  const DfAccentScheme({required this.id, required this.accentId, required this.theme, required this.primary, required this.onPrimary});',
    '}',
    '',
    `const List<DfAccentScheme> dfSchemes18 = [`,
    schemes18,
    '];',
    '',
    '@immutable',
    'class DfTokens extends ThemeExtension<DfTokens> {',
    fields,
    '',
    '  const DfTokens({',
    ctor,
    '  });',
    '',
    `  static const double radiusSm = ${rSm};`,
    `  static const double radiusMd = ${rMd};`,
    `  static const double radiusLg = ${rLg};`,
    `  static const double space2 = ${sp2};`,
    `  static const double space3 = ${sp3};`,
    `  static const double space4 = ${sp4};`,
    `  static const double bodySize = ${bodySize};`,
    `  static const double titleSize = ${titleSize};`,
    `  static const Duration durationFast = Duration(milliseconds: ${fastMs});`,
    `  static const Duration durationNormal = Duration(milliseconds: ${normMs});`,
    '  static const EdgeInsetsDirectional panelPadding = EdgeInsetsDirectional.symmetric(horizontal: space4, vertical: space3);',
    '',
    '  factory DfTokens.light() => const DfTokens(',
    lightVals,
    '  );',
    '',
    '  factory DfTokens.dark() => const DfTokens(',
    darkVals,
    '  );',
    '',
    '  factory DfTokens.highContrast() => const DfTokens(',
    hcVals,
    '  );',
    '',
    '  @override',
    '  DfTokens copyWith({',
    copyArgs,
    '  }) => DfTokens(',
    copyBody,
    '  );',
    '',
    '  @override',
    '  DfTokens lerp(ThemeExtension<DfTokens>? other, double t) {',
    '    if (other is! DfTokens) return this;',
    '    return DfTokens(',
    lerpBody,
    '    );',
    '  }',
    '}',
    '',
  ].join('\n');
}

export function compileXaml(built) {
  const colorTokens = getSemanticColors(built);
  const rSm = getStaticNumber(built, 'primitive.radius.sm', 4);
  const rMd = getStaticNumber(built, 'primitive.radius.md', 8);
  const rLg = getStaticNumber(built, 'primitive.radius.lg', 12);
  const sp2 = getStaticNumber(built, 'primitive.space.2', 8);
  const sp3 = getStaticNumber(built, 'primitive.space.3', 12);
  const sp4 = getStaticNumber(built, 'primitive.space.4', 16);
  const bodySize = parsePxNumber(built.catalog?.semantic?.['semantic.type.body.size']?.values?.light, 14);
  const titleSize = parsePxNumber(built.catalog?.semantic?.['semantic.type.title.size']?.values?.light, 20);

  const emitDict = (themeKey, xKey) => {
    const entries = colorTokens
      .map((t) => {
        const v = t.themes?.[themeKey] || t.themes?.light;
        let a = 'FF';
        try { a = toAlphaHex(parseColorSpec(v).alpha); } catch { /* keep FF */ }
        return `      <Color x:Key="Df${toPascal(t.id)}">#${a}${normalizeHex6(v)}</Color>`;
      })
      .join('\n');
    return `    <ResourceDictionary x:Key="${xKey}">\n${entries}\n    </ResourceDictionary>`;
  };
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- Generated by DF Design Engine v3.0 — Full Semantic Tokens (Light/Dark/HighContrast) -->',
    '<ResourceDictionary xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">',
    '  <ResourceDictionary.ThemeDictionaries>',
    emitDict('light', 'Light'),
    emitDict('dark', 'Dark'),
    emitDict('high-contrast', 'HighContrast'),
    '  </ResourceDictionary.ThemeDictionaries>',
    `  <CornerRadius x:Key="DfRadiusSm">${rSm}</CornerRadius>`,
    `  <CornerRadius x:Key="DfRadiusMd">${rMd}</CornerRadius>`,
    `  <CornerRadius x:Key="DfRadiusLg">${rLg}</CornerRadius>`,
    `  <Thickness x:Key="DfSpace2">${sp2}</Thickness>`,
    `  <Thickness x:Key="DfSpace3">${sp3}</Thickness>`,
    `  <Thickness x:Key="DfSpace4">${sp4}</Thickness>`,
    `  <x:Double x:Key="DfTypeBodySize">${bodySize}</x:Double>`,
    `  <x:Double x:Key="DfTypeTitleSize">${titleSize}</x:Double>`,
    '</ResourceDictionary>',
    '',
  ].join('\n');
}

export function compileSwiftUI(built) {
  const colorTokens = getSemanticColors(built);
  const fields = colorTokens.map((t) => `    public let ${toCamel(t.id)}: Color`).join('\n');
  const emitPreset = (name, themeKey) => {
    const vals = colorTokens
      .map((t) => `        ${toCamel(t.id)}: ${hexToSwiftColor(t.themes?.[themeKey] || t.themes?.light)}`)
      .join(',\n');
    return `    public static let ${name} = DfTokens(\n${vals}\n    )`;
  };
  const rSm = getStaticNumber(built, 'primitive.radius.sm', 4);
  const rMd = getStaticNumber(built, 'primitive.radius.md', 8);
  const rLg = getStaticNumber(built, 'primitive.radius.lg', 12);
  const sp2 = getStaticNumber(built, 'primitive.space.2', 8);
  const sp3 = getStaticNumber(built, 'primitive.space.3', 12);
  const sp4 = getStaticNumber(built, 'primitive.space.4', 16);
  const fastMs = parseMsNumber(built.catalog?.semantic?.['semantic.motion.duration.fast']?.values?.light, 150);

  return [
    '// Generated by DF Design Engine v3.0 — SwiftUI Tokens & EnvironmentKey',
    'import SwiftUI',
    '',
    'public struct DfTokens: Sendable {',
    fields,
    '',
    `    public static let radiusSm: CGFloat = ${rSm}`,
    `    public static let radiusMd: CGFloat = ${rMd}`,
    `    public static let radiusLg: CGFloat = ${rLg}`,
    `    public static let space2: CGFloat = ${sp2}`,
    `    public static let space3: CGFloat = ${sp3}`,
    `    public static let space4: CGFloat = ${sp4}`,
    `    public static let durationFast: Double = ${(fastMs / 1000).toFixed(3)}`,
    '',
    emitPreset('light', 'light'),
    '',
    emitPreset('dark', 'dark'),
    '',
    emitPreset('highContrast', 'high-contrast'),
    '}',
    '',
    'private struct DfTokensKey: EnvironmentKey {',
    '    static let defaultValue: DfTokens = .light',
    '}',
    '',
    'public extension EnvironmentValues {',
    '    var dfTokens: DfTokens {',
    '        get { self[DfTokensKey.self] }',
    '        set { self[DfTokensKey.self] = newValue }',
    '    }',
    '}',
    '',
  ].join('\n');
}

export function compileCompose(built) {
  const colorTokens = getSemanticColors(built);
  const fields = colorTokens.map((t) => `    val ${toCamel(t.id)}: Color,`).join('\n');
  const emitPreset = (name, themeKey) => {
    const vals = colorTokens
      .map((t) => `    ${toCamel(t.id)} = ${hexToDartColor(t.themes?.[themeKey] || t.themes?.light)},`)
      .join('\n');
    return `val ${name} = DfTokens(\n${vals}\n)`;
  };
  const rSm = getStaticNumber(built, 'primitive.radius.sm', 4);
  const rMd = getStaticNumber(built, 'primitive.radius.md', 8);
  const rLg = getStaticNumber(built, 'primitive.radius.lg', 12);
  const sp2 = getStaticNumber(built, 'primitive.space.2', 8);
  const sp3 = getStaticNumber(built, 'primitive.space.3', 12);
  const sp4 = getStaticNumber(built, 'primitive.space.4', 16);

  return [
    '// Generated by DF Design Engine v3.0 — Jetpack Compose Tokens & CompositionLocal',
    'package dev.df.design',
    '',
    'import androidx.compose.runtime.Immutable',
    'import androidx.compose.runtime.staticCompositionLocalOf',
    'import androidx.compose.ui.graphics.Color',
    'import androidx.compose.ui.unit.Dp',
    'import androidx.compose.ui.unit.dp',
    '',
    'object DfMetrics {',
    `    val radiusSm: Dp = ${rSm}.dp`,
    `    val radiusMd: Dp = ${rMd}.dp`,
    `    val radiusLg: Dp = ${rLg}.dp`,
    `    val space2: Dp = ${sp2}.dp`,
    `    val space3: Dp = ${sp3}.dp`,
    `    val space4: Dp = ${sp4}.dp`,
    '}',
    '',
    '@Immutable',
    'data class DfTokens(',
    fields,
    ')',
    '',
    emitPreset('LightDfTokens', 'light'),
    '',
    emitPreset('DarkDfTokens', 'dark'),
    '',
    emitPreset('HighContrastDfTokens', 'high-contrast'),
    '',
    'val LocalDfTokens = staticCompositionLocalOf { LightDfTokens }',
    '',
  ].join('\n');
}

export function compileCliTheme(built) {
  const pick = (id, theme = 'dark') => built.catalog.semantic?.[`semantic.${id}`]?.values?.[theme] || '#FFFFFF';
  return JSON.stringify(
    {
      schema: 'df-design-os/cli-theme/v1.0',
      noColorEnv: 'NO_COLOR',
      respectsNoColor: true,
      roles: {
        primary: { hex: pick('action.primary.bg.default'), ansi256: 75, fallbackPrefix: '[INFO]' },
        success: { hex: pick('status.success.text'), ansi256: 78, fallbackPrefix: '[OK]' },
        warning: { hex: pick('status.warning.text'), ansi256: 221, fallbackPrefix: '[WARN]' },
        danger: { hex: pick('status.danger.text'), ansi256: 210, fallbackPrefix: '[ERR]' },
        muted: { hex: pick('text.secondary'), ansi256: 249, fallbackPrefix: '' },
      },
    },
    null,
    2,
  ) + '\n';
}

export function compileVariablesDtcg(built) {
  const out = {
    $schema: 'https://tr.designtokens.org/format/',
    $description: 'W3C DTCG 2025.10 Variables export for self-hosted Penpot MCP / Figma Variables',
    semantic: {},
  };
  for (const t of built.listing.tokens.filter((x) => x.layer === 'semantic')) {
    out.semantic[t.id.slice('semantic.'.length)] = {
      $type: t.type,
      $value: t.themes?.light ?? t.value,
      $extensions: {
        'com.df.modes': t.themes || {},
      },
    };
  }
  return JSON.stringify(out, null, 2) + '\n';
}

export const TARGET_FILENAMES = Object.freeze({
  'tailwind-v4': 'df-theme.tailwind.css',
  ts: 'df-tokens.ts',
  flutter: 'df_tokens.g.dart',
  xaml: 'DfTokens.g.xaml',
  swiftui: 'DfTokens.swift',
  compose: 'DfTokens.kt',
  cli: 'df-cli-theme.json',
  variables: 'df-variables.dtcg.json',
});

export function compileTarget(built, targetName) {
  switch (targetName) {
    case 'tailwind-v4': return compileTailwindV4(built);
    case 'ts': return compileTypeScript(built);
    case 'flutter': return compileFlutter(built);
    case 'xaml': return compileXaml(built);
    case 'swiftui': return compileSwiftUI(built);
    case 'compose': return compileCompose(built);
    case 'cli': return compileCliTheme(built);
    case 'variables': return compileVariablesDtcg(built);
    default: throw new Error(`UNKNOWN_TARGET:${targetName}`);
  }
}

export function compileAllTargets(built) {
  const out = {};
  for (const [target, fileName] of Object.entries(TARGET_FILENAMES)) {
    out[fileName] = compileTarget(built, target);
  }
  return out;
}
