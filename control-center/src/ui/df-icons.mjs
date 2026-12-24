const ICONS = Object.freeze({
  'arrow-right': [1, 'M5 12h14', 'm13 6 6 6-6 6'],
  'chevron-right': [1, 'm9 6 6 6-6 6'],
  'external-link': [1, 'M14 5h5v5', 'M10 14 19 5', 'M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5'],
  command: [0, 'M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3'],
  search: [0, 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14', 'm20 20-3.5-3.5'],
  sliders: [0, 'M4 7h10', 'M18 7h2', 'M4 17h4', 'M12 17h8', 'M16 5v4', 'M10 15v4'],
  plus: [0, 'M12 5v14', 'M5 12h14'],
  close: [0, 'M6 6l12 12', 'M18 6 6 18'],
  check: [0, 'm5 12 4.5 4.5L19 7'],
  trash: [0, 'M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'],
  edit: [0, 'M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z'],
  'clipboard-check': [0, 'M8 4h8v3H8z', 'M6 6H5v14h14V6h-1', 'm9 14 2 2 4-4'],
  refresh: [0, 'M20 6v5h-5', 'M4 18v-5h5', 'M18.5 11A7 7 0 0 0 6.8 6.8L5 9', 'M5.5 13a7 7 0 0 0 11.7 4.2L19 15'],
  play: [1, 'm7 5 12 7-12 7z'],
  pause: [0, 'M8 5h3v14H8z', 'M14 5h3v14h-3z'],
  stop: [0, 'M6 6h12v12H6z'],
  'check-circle': [0, 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'm8.5 12.5 2.5 2.5 4.5-5'],
  'alert-triangle': [0, 'M12 3 2.5 20h19z', 'M12 9v5', 'M12 17h.01'],
  'alert-circle': [0, 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 8v5', 'M12 16h.01'],
  info: [0, 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 11v5', 'M12 8h.01'],
  clock: [0, 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 7v5l3 2'],
  'shield-check': [0, 'M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z', 'm9 12 2 2 4-4'],
  folder: [0, 'M3 6h6l2 2h10v11H3z'],
  file: [0, 'M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  'file-code': [0, 'M6 3h8l4 4v14H6z', 'm10 12-2 2 2 2', 'm14 12 2 2-2 2'],
  'git-pull-request': [0, 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6', 'M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6', 'M6 9v12', 'M18 15V9a3 3 0 0 0-3-3h-3'],
  terminal: [0, 'm5 7 5 5-5 5', 'M12 17h7'],
  database: [0, 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3', 'M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6'],
  'bar-chart': [0, 'M5 20v-7', 'M12 20V5', 'M19 20v-11', 'M3 20h18'],
  'layout-sidebar': [1, 'M4 5h16v14H4z', 'M9 5v14'],
  sun: [0, 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8', 'M12 2v2', 'M12 20v2', 'M4.9 4.9l1.4 1.4', 'M17.7 17.7l1.4 1.4', 'M2 12h2', 'M20 12h2', 'M4.9 19.1l1.4-1.4', 'M17.7 6.3l1.4-1.4'],
  moon: [0, 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z'],
  contrast: [0, 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M12 3v18'],
  globe: [0, 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'],
  sparkles: [0, 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z'],
  bot: [0, 'M6 8h12v10H6z', 'M12 4v4', 'M9.5 12h.01', 'M14.5 12h.01', 'M9.5 15h5', 'M3 12h3', 'M18 12h3'],
  wand: [0, 'M4 20 16 8', 'M14 6l4 4', 'M18 3l.6 1.9L20.5 5.5l-1.9.6L18 8l-.6-1.9-1.9-.6 1.9-.6z'],
  repeat: [0, 'm17 2 4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'm7 22-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'],
  message: [0, 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  user: [0, 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M4 20a8 8 0 0 1 16 0'],
  calendar: [0, 'M5 5h14v15H5z', 'M16 3v4', 'M8 3v4', 'M5 10h14'],
});

export function dfIcon(id, { size = 14, strokeWidth = 1.75, className = '' } = {}) {
  const def = ICONS[id] || ICONS.info;
  const s = Math.max(12, Math.min(32, Number(size) || 14));
  const cls = className ? `df-icon ${className}` : 'df-icon';
  const mir = def[0] ? ' data-rtl-mirror="true"' : '';
  const body = def.slice(1).map((d) => `<path d="${d}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" class="${cls}"${mir} aria-hidden="true">${body}</svg>`;
}
