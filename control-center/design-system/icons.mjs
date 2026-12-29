#!/usr/bin/env node
/**
 * DF Design Engine v3.0 — Zero-Dep SVG Stroke Icon Set (df-stroke-24, 64 icons).
 * Strictly stroke="currentColor", viewBox="0 0 24 24", no scripts/handlers/raw hex.
 * Directional icons declare mirrorRtl: true for Rule 15 RTL mirroring.
 *
 * CLI:
 *   node icons.mjs --list [--category <cat>]
 *   node icons.mjs --svg <id> [--size 20] [--stroke 1.5] [--dir ltr|rtl]
 *   node icons.mjs --sprite [--ids a,b,c]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ICONS_LIST = [
  // Navigation & Directional (mirrorRtl where directional)
  { id: 'arrow-right', category: 'navigation', mirrorRtl: true, paths: ['M5 12h14', 'm13 6 6 6-6 6'] },
  { id: 'arrow-left', category: 'navigation', mirrorRtl: true, paths: ['M19 12H5', 'm11 18-6-6 6-6'] },
  { id: 'arrow-up', category: 'navigation', mirrorRtl: false, paths: ['M12 19V5', 'm6 11 6-6 6 6'] },
  { id: 'arrow-down', category: 'navigation', mirrorRtl: false, paths: ['M12 5v14', 'm18 13-6 6-6-6'] },
  { id: 'chevron-right', category: 'navigation', mirrorRtl: true, paths: ['m9 6 6 6-6 6'] },
  { id: 'chevron-left', category: 'navigation', mirrorRtl: true, paths: ['m15 6-6 6 6 6'] },
  { id: 'chevron-down', category: 'navigation', mirrorRtl: false, paths: ['m6 9 6 6 6-6'] },
  { id: 'chevron-up', category: 'navigation', mirrorRtl: false, paths: ['m6 15 6-6 6 6'] },
  { id: 'external-link', category: 'navigation', mirrorRtl: true, paths: ['M14 5h5v5', 'M10 14 19 5', 'M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5'] },
  { id: 'home', category: 'navigation', mirrorRtl: false, paths: ['M3 10.5 12 3l9 7.5', 'M5 9.5V20h14V9.5', 'M9 20v-6h6v6'] },
  { id: 'menu', category: 'navigation', mirrorRtl: false, paths: ['M4 6h16', 'M4 12h16', 'M4 18h16'] },
  { id: 'command', category: 'navigation', mirrorRtl: false, paths: ['M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3'] },
  { id: 'undo', category: 'navigation', mirrorRtl: true, paths: ['M3 9h11a5 5 0 0 1 0 10H9', 'm7 5-4 4 4 4'] },
  { id: 'redo', category: 'navigation', mirrorRtl: true, paths: ['M21 9H10a5 5 0 0 0 0 10h5', 'm17 5 4 4-4 4'] },

  // Actions & Controls
  { id: 'search', category: 'action', mirrorRtl: false, paths: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14', 'm20 20-3.5-3.5'] },
  { id: 'filter', category: 'action', mirrorRtl: false, paths: ['M4 5h16l-6.5 7.5V19l-3-1.5v-5z'] },
  { id: 'sliders', category: 'action', mirrorRtl: false, paths: ['M4 7h10', 'M18 7h2', 'M4 17h4', 'M12 17h8', 'M16 5v4', 'M10 15v4'] },
  { id: 'settings', category: 'action', mirrorRtl: false, paths: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8', 'M12 2v3', 'M12 19v3', 'M4.9 4.9 7 7', 'M17 17l2.1 2.1', 'M2 12h3', 'M19 12h3', 'M4.9 19.1 7 17', 'M17 7l2.1-2.1'] },
  { id: 'plus', category: 'action', mirrorRtl: false, paths: ['M12 5v14', 'M5 12h14'] },
  { id: 'minus', category: 'action', mirrorRtl: false, paths: ['M5 12h14'] },
  { id: 'close', category: 'action', mirrorRtl: false, paths: ['M6 6l12 12', 'M18 6 6 18'] },
  { id: 'check', category: 'action', mirrorRtl: false, paths: ['m5 12 4.5 4.5L19 7'] },
  { id: 'trash', category: 'action', mirrorRtl: false, paths: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'] },
  { id: 'edit', category: 'action', mirrorRtl: false, paths: ['M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z'] },
  { id: 'copy', category: 'action', mirrorRtl: false, paths: ['M9 9h10v10H9z', 'M5 15H4V4h11v1'] },
  { id: 'clipboard-check', category: 'action', mirrorRtl: false, paths: ['M8 4h8v3H8z', 'M6 6H5v14h14V6h-1', 'm9 14 2 2 4-4'] },
  { id: 'download', category: 'action', mirrorRtl: false, paths: ['M12 4v11', 'm7 10 5 5 5-5', 'M5 20h14'] },
  { id: 'upload', category: 'action', mirrorRtl: false, paths: ['M12 15V4', 'm7 9 5-5 5 5', 'M5 20h14'] },
  { id: 'refresh', category: 'action', mirrorRtl: false, paths: ['M20 6v5h-5', 'M4 18v-5h5', 'M18.5 11A7 7 0 0 0 6.8 6.8L5 9', 'M5.5 13a7 7 0 0 0 11.7 4.2L19 15'] },
  { id: 'play', category: 'action', mirrorRtl: true, paths: ['m7 5 12 7-12 7z'] },
  { id: 'pause', category: 'action', mirrorRtl: false, paths: ['M8 5h3v14H8z', 'M14 5h3v14h-3z'] },
  { id: 'stop', category: 'action', mirrorRtl: false, paths: ['M6 6h12v12H6z'] },
  { id: 'sort', category: 'action', mirrorRtl: false, paths: ['m8 9 4-4 4 4', 'm16 15-4 4-4-4'] },

  // Status & Security
  { id: 'check-circle', category: 'status', mirrorRtl: false, paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'm8.5 12.5 2.5 2.5 4.5-5'] },
  { id: 'alert-triangle', category: 'status', mirrorRtl: false, paths: ['M12 3 2.5 20h19z', 'M12 9v5', 'M12 17h.01'] },
  { id: 'alert-circle', category: 'status', mirrorRtl: false, paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 8v5', 'M12 16h.01'] },
  { id: 'info', category: 'status', mirrorRtl: false, paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 11v5', 'M12 8h.01'] },
  { id: 'help-circle', category: 'status', mirrorRtl: false, paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M9.5 9.5a2.5 2.5 0 0 1 4.9.7c0 1.8-2.4 2.1-2.4 3.8', 'M12 17h.01'] },
  { id: 'bell', category: 'status', mirrorRtl: false, paths: ['M6 16v-4a6 6 0 1 1 12 0v4l2 2H4z', 'M10 18a2 2 0 0 0 4 0'] },
  { id: 'wifi-off', category: 'status', mirrorRtl: false, paths: ['M3 3l18 18', 'M5 10a12 12 0 0 1 5.5-2.6', 'M15.5 7.7A12 12 0 0 1 19 10', 'M8.5 14a6 6 0 0 1 5-1.6', 'M12 18h.01'] },
  { id: 'clock', category: 'status', mirrorRtl: false, paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 7v5l3 2'] },
  { id: 'eye', category: 'security', mirrorRtl: false, paths: ['M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6'] },
  { id: 'eye-off', category: 'security', mirrorRtl: false, paths: ['M3 3l18 18', 'M10.6 6.2A10 10 0 0 1 22 12s-1.2 2.1-3.3 3.7', 'M6.2 6.8C3.6 8.6 2 12 2 12s3.5 6 10 6a9.6 9.6 0 0 0 4.5-1.1'] },
  { id: 'lock', category: 'security', mirrorRtl: false, paths: ['M5 11h14v9H5z', 'M8 11V8a4 4 0 0 1 8 0v3'] },
  { id: 'unlock', category: 'security', mirrorRtl: false, paths: ['M5 11h14v9H5z', 'M8 11V8a4 4 0 0 1 7.6-1.7'] },
  { id: 'shield', category: 'security', mirrorRtl: false, paths: ['M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z'] },
  { id: 'shield-check', category: 'security', mirrorRtl: false, paths: ['M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z', 'm9 12 2 2 4-4'] },
  { id: 'key', category: 'security', mirrorRtl: false, paths: ['M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'm11.5 11.5 9.5 0', 'M18 11.5V15', 'M20.5 11.5V14'] },

  // Files, Code & Git
  { id: 'folder', category: 'files', mirrorRtl: false, paths: ['M3 6h6l2 2h10v11H3z'] },
  { id: 'file', category: 'files', mirrorRtl: false, paths: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'] },
  { id: 'file-code', category: 'files', mirrorRtl: false, paths: ['M6 3h8l4 4v14H6z', 'm10 12-2 2 2 2', 'm14 12 2 2-2 2'] },
  { id: 'git-branch', category: 'code', mirrorRtl: false, paths: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6', 'M18 9a9 9 0 0 1-9 9'] },
  { id: 'git-commit', category: 'code', mirrorRtl: false, paths: ['M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6', 'M3 12h6', 'M15 12h6'] },
  { id: 'git-pull-request', category: 'code', mirrorRtl: false, paths: ['M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6', 'M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6', 'M6 9v12', 'M18 15V9a3 3 0 0 0-3-3h-3'] },
  { id: 'terminal', category: 'code', mirrorRtl: false, paths: ['m5 7 5 5-5 5', 'M12 17h7'] },
  { id: 'diff', category: 'code', mirrorRtl: false, paths: ['M12 5v8', 'M8 9h8', 'M8 18h8'] },

  // Data, Layout, Theme & AI-Native
  { id: 'database', category: 'data', mirrorRtl: false, paths: ['M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3', 'M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6'] },
  { id: 'table', category: 'data', mirrorRtl: false, paths: ['M4 5h16v14H4z', 'M4 10h16', 'M10 10v9'] },
  { id: 'bar-chart', category: 'data', mirrorRtl: false, paths: ['M5 20v-7', 'M12 20V5', 'M19 20v-11', 'M3 20h18'] },
  { id: 'layout-sidebar', category: 'layout', mirrorRtl: true, paths: ['M4 5h16v14H4z', 'M9 5v14'] },
  { id: 'sun', category: 'theme', mirrorRtl: false, paths: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8', 'M12 2v2', 'M12 20v2', 'M4.9 4.9l1.4 1.4', 'M17.7 17.7l1.4 1.4', 'M2 12h2', 'M20 12h2', 'M4.9 19.1l1.4-1.4', 'M17.7 6.3l1.4-1.4'] },
  { id: 'moon', category: 'theme', mirrorRtl: false, paths: ['M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z'] },
  { id: 'contrast', category: 'theme', mirrorRtl: false, paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 3v18'] },
  { id: 'globe', category: 'theme', mirrorRtl: false, paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'] },
  { id: 'sparkles', category: 'ai', mirrorRtl: false, paths: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z'] },
  { id: 'bot', category: 'ai', mirrorRtl: false, paths: ['M6 8h12v10H6z', 'M12 4v4', 'M9.5 12h.01', 'M14.5 12h.01', 'M9.5 15h5', 'M3 12h3', 'M18 12h3'] },
  { id: 'wand', category: 'ai', mirrorRtl: false, paths: ['M4 20 16 8', 'M14 6l4 4', 'M18 3l.6 1.9L20.5 5.5l-1.9.6L18 8l-.6-1.9-1.9-.6 1.9-.6z'] },
];

export const DF_STROKE_24_ICONS = Object.freeze(
  Object.fromEntries(ICONS_LIST.map((icon) => [icon.id, Object.freeze({ ...icon, paths: Object.freeze(icon.paths) })])),
);

function escapeAttr(val) {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function listIcons({ category = '', query = '' } = {}) {
  const cat = String(category || '').trim().toLowerCase();
  const q = String(query || '').trim().toLowerCase();
  return ICONS_LIST
    .filter((it) => (!cat || it.category === cat) && (!q || it.id.includes(q) || it.category.includes(q)))
    .map(({ id, category: c, mirrorRtl }) => ({ id, category: c, mirrorRtl }));
}

export function renderIconSvg(id, { size = 20, strokeWidth = 1.5, dir = 'ltr', ariaLabel = '' } = {}) {
  const icon = DF_STROKE_24_ICONS[String(id || '')];
  if (!icon) throw new Error(`UNKNOWN_ICON:${id}`);
  const s = Math.max(12, Math.min(64, Number(size) || 20));
  const sw = Math.max(1, Math.min(2.5, Number(strokeWidth) || 1.5));
  const flip = icon.mirrorRtl && dir === 'rtl';
  const a11y = ariaLabel
    ? `role="img" aria-label="${escapeAttr(ariaLabel)}"`
    : 'aria-hidden="true"';
  const cls = flip ? ' class="df-icon df-icon-rtl-flip" data-rtl-mirror="true"' : ` class="df-icon"${icon.mirrorRtl ? ' data-rtl-mirror="true"' : ''}`;
  const pathMarkup = icon.paths.map((d) => `<path d="${escapeAttr(d)}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${cls} ${a11y}>${pathMarkup}</svg>`;
}

export function buildIconSpriteSvg(iconIds = null) {
  const ids = Array.isArray(iconIds) && iconIds.length > 0
    ? [...new Set(iconIds.map((x) => String(x || '').trim()).filter((x) => Object.hasOwn(DF_STROKE_24_ICONS, x)))]
    : ICONS_LIST.map((i) => i.id);
  const symbols = ids.map((id) => {
    const icon = DF_STROKE_24_ICONS[id];
    const body = icon.paths.map((d) => `<path d="${escapeAttr(d)}"/>`).join('');
    const mirror = icon.mirrorRtl ? ' data-rtl-mirror="true"' : '';
    return `  <symbol id="df-icon-${escapeAttr(id)}" viewBox="0 0 24 24"${mirror}>${body}</symbol>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" hidden>\n${symbols.join('\n')}\n</svg>\n`;
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : '';
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) {
    const category = parseFlag(args, '--category');
    const query = parseFlag(args, '--query');
    process.stdout.write(JSON.stringify({ library: 'df-stroke-24', count: listIcons({ category, query }).length, icons: listIcons({ category, query }) }) + '\n');
    return;
  }
  const svgId = parseFlag(args, '--svg');
  if (svgId) {
    process.stdout.write(renderIconSvg(svgId, {
      size: Number(parseFlag(args, '--size') || 20),
      strokeWidth: Number(parseFlag(args, '--stroke') || 1.5),
      dir: parseFlag(args, '--dir') || 'ltr',
    }) + '\n');
    return;
  }
  if (args.includes('--sprite')) {
    const idsRaw = parseFlag(args, '--ids');
    const ids = idsRaw ? idsRaw.split(',').map((s) => s.trim()).filter(Boolean) : null;
    process.stdout.write(buildIconSpriteSvg(ids));
    return;
  }
  process.stderr.write('USAGE: icons.mjs (--list [--category <c>] | --svg <id> [--dir rtl] | --sprite [--ids a,b])\n');
  process.exit(2);
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'icons.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) main();
