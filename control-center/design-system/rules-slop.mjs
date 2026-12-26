/**
 * DF Design Engine v3.0 (Wave 3, T-448) — Anti-Slop Linter v2 Rule Engine.
 * Zero dependencies, Node >= 22 ESM.
 *
 * Implements all 35 DS-SLOP-01..35 rules + DS-A11Y-01, DS-A11Y-02, DS-WARN-02
 * and an independent 8-axis 0..4 rubric mapper for design.audit.v1.
 */
import path from 'node:path';

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
const BUTTON_EMOJI_RE = /[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]\u{FE0F}/u;
const PURPLE_HEX_RE = /#(?:8b5cf6|7c3aed|a855f7|9333ea|6d28d9|c026d3|d946ef|e879f9|bf5af2|8a2be2|9b5de5)\b/i;

export const SLOP_RULES = [
  {
    id: 'DS-SLOP-01',
    group: 'slop',
    axis: 'consistency',
    blocker: true,
    weight: 3,
    title: 'Raw hex/rgb/hsl color literal outside tokens/',
    test: (ctx) => ctx.hardcodedHex,
    fix: 'Replace raw hex colors with semantic tokens (var(--df-*)).',
  },
  {
    id: 'DS-SLOP-02',
    group: 'slop',
    axis: 'originality',
    blocker: true,
    weight: 3,
    title: 'Purple/violet AI-slop gradient cliché',
    test: (ctx) => ctx.gradientPurple,
    fix: 'Remove generic purple/violet gradients; use calibrated tonal surfaces.',
  },
  {
    id: 'DS-SLOP-03',
    group: 'slop',
    axis: 'originality',
    blocker: true,
    weight: 3,
    title: 'Decorative ambient glow orbs or floating background blobs',
    test: (ctx) => ctx.glowBlobs,
    fix: 'Remove decorative blur blobs/orbs; create depth via tonal layers and 1px hairlines.',
  },
  {
    id: 'DS-SLOP-04',
    group: 'slop',
    axis: 'hierarchy',
    blocker: true,
    weight: 2,
    title: 'Card-in-card nesting exceeds 2 levels',
    test: (ctx) => ctx.cardNestingOverflow,
    fix: 'Flatten layout hierarchy to <= 2 nested card/panel containers; use spacing or dividers.',
  },
  {
    id: 'DS-SLOP-05',
    group: 'warn',
    axis: 'originality',
    blocker: false,
    weight: 2,
    title: 'Generic 3-card feature/icon-grid AI-slop boilerplate',
    test: (ctx) => ctx.genericFeatureGrid,
    fix: 'Replace cliché feature grids with domain-specific workflows and concrete evidence.',
  },
  {
    id: 'DS-SLOP-06',
    group: 'slop',
    axis: 'craft',
    blocker: true,
    weight: 3,
    title: 'Emoji used as UI control icon',
    test: (ctx) => ctx.emojiIcons,
    fix: 'Use the unified vector SVG icon set (df-stroke-24) instead of system emoji.',
  },
  {
    id: 'DS-SLOP-07',
    group: 'warn',
    axis: 'craft',
    blocker: false,
    weight: 2,
    title: 'Primary control CSS missing hover/active/disabled states',
    test: (ctx) => ctx.missingControlStates,
    fix: 'Define :hover, :active, and :disabled/[aria-disabled] states for interactive controls.',
  },
  {
    id: 'DS-SLOP-08',
    group: 'slop',
    axis: 'truthfulness',
    blocker: true,
    weight: 3,
    title: 'Lorem ipsum or fake vanity metrics',
    test: (ctx) => ctx.lorem || ctx.fakeMetrics,
    fix: 'Use real domain fixtures or explicitly labeled synthetic previews.',
  },
  {
    id: 'DS-SLOP-09',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 3,
    title: 'backdrop-filter blur without prefers-reduced-transparency fallback',
    test: (ctx) => ctx.unsafeGlass,
    fix: 'Add @media (prefers-reduced-transparency: reduce) opaque fallback and restrict blur to nav chrome.',
  },
  {
    id: 'DS-SLOP-10',
    group: 'slop',
    axis: 'practicality',
    blocker: true,
    weight: 2,
    title: 'Physical left/right CSS properties instead of logical inline/start/end',
    test: (ctx) => ctx.physicalCss,
    fix: 'Use margin-inline/padding-inline/inset-inline/text-align: start|end for RTL readiness.',
  },
  {
    id: 'DS-SLOP-11',
    group: 'slop',
    axis: 'consistency',
    blocker: false,
    weight: 2,
    title: 'Inline style= or on*= event handler attribute',
    test: (ctx) => ctx.inlineStyle || ctx.inlineHandler,
    fix: 'Move styles to CSS classes/tokens and bind events declaratively.',
  },
  {
    id: 'DS-SLOP-12',
    group: 'warn',
    axis: 'consistency',
    blocker: false,
    weight: 2,
    title: 'Raw un-tokenized font-size typography abuse',
    test: (ctx) => ctx.rawFontSizeAbuse,
    fix: 'Use semantic typography tokens (var(--df-type-*)) and keep sizes within 11px..96px.',
  },
  {
    id: 'DS-SLOP-13',
    group: 'warn',
    axis: 'craft',
    blocker: false,
    weight: 2,
    title: 'Missing tabular-nums on numeric KPI/metric/table CSS',
    test: (ctx) => ctx.missingTabularNums,
    fix: 'Add font-variant-numeric: tabular-nums to numeric KPIs, metrics, and data table cells.',
  },
  {
    id: 'DS-SLOP-14',
    group: 'warn',
    axis: 'practicality',
    blocker: false,
    weight: 1,
    title: 'Unisolated bidi token (code/URL/IP/SHA/email) inside RTL container',
    test: (ctx) => ctx.unisolatedBidi,
    fix: 'Wrap technical strings inside dir="rtl" regions with <bdi dir="ltr">...</bdi>.',
  },
  {
    id: 'DS-SLOP-15',
    group: 'warn',
    axis: 'hierarchy',
    blocker: false,
    weight: 2,
    title: 'Badge/pill spam (>3 adjacent pills) or bloated 100vh dashboard hero',
    test: (ctx) => ctx.pillSpam || ctx.bloatedHero,
    fix: 'Keep <= 3 adjacent status pills and avoid min-height: 100vh heroes in workbench views.',
  },
  {
    id: 'DS-SLOP-16',
    group: 'slop',
    axis: 'originality',
    blocker: true,
    weight: 3,
    title: 'Decor stacking (simultaneous gradient + blur + heavy shadow)',
    test: (ctx) => ctx.decorStacking,
    fix: 'Keep at most one leading surface treatment (tonal shift + 1px hairline).',
  },
  {
    id: 'DS-SLOP-17',
    group: 'slop',
    axis: 'consistency',
    blocker: true,
    weight: 2,
    title: 'Direct --df-primitive-* / --df-p-* reference in product code',
    test: (ctx) => ctx.primitiveVarLeak,
    fix: 'Reference semantic or component tokens (--df-surface-*, --df-text-*, --df-button-*), never primitive vars.',
  },
  {
    id: 'DS-SLOP-18',
    group: 'slop',
    axis: 'consistency',
    blocker: true,
    weight: 3,
    title: 'Design system bypass (CustomButton/Modal2/eslint-disable)',
    test: (ctx) => ctx.bypassPattern,
    fix: 'Reuse registered primitives and remove rule suppression comments.',
  },
  {
    id: 'DS-SLOP-19',
    group: 'slop',
    axis: 'craft',
    blocker: false,
    weight: 2,
    title: 'transition: all or click handler on non-interactive div/span',
    test: (ctx) => ctx.transitionAll || ctx.clickableDiv,
    fix: 'Transition explicit properties and use <button>/<a> for interactive triggers.',
  },
  {
    id: 'DS-SLOP-20',
    group: 'warn',
    axis: 'specificity',
    blocker: false,
    weight: 1,
    title: 'UX-copywriting cliché / stop-word',
    test: (ctx) => ctx.copyStopWords,
    fix: 'Replace generic hype words ("бесшовный", "революционный", "next-gen AI-powered") with concrete actions.',
  },
  {
    id: 'DS-SLOP-21',
    group: 'slop',
    axis: 'consistency',
    blocker: true,
    weight: 3,
    title: 'Tailwind arbitrary hex color bypass (bg-[#...]/text-[#...])',
    test: (ctx) => ctx.tailwindArbitraryHex,
    fix: 'Map Tailwind colors to semantic DF tokens instead of arbitrary hex brackets.',
  },
  {
    id: 'DS-SLOP-22',
    group: 'warn',
    axis: 'consistency',
    blocker: false,
    weight: 2,
    title: 'Hardcoded Tailwind palette class bypass (bg-slate-*/border-gray-*)',
    test: (ctx) => ctx.tailwindPaletteBypass,
    fix: 'Use DF semantic theme utilities instead of hardcoded Tailwind gray/slate/purple classes.',
  },
  {
    id: 'DS-SLOP-23',
    group: 'warn',
    axis: 'specificity',
    blocker: false,
    weight: 1,
    title: 'Eyebrow-above-heading spam (uppercase tracked-out eyebrow)',
    test: (ctx) => ctx.eyebrowSpam,
    fix: 'Use clear typographic scale and concise headings instead of uppercase eyebrow clichés.',
  },
  {
    id: 'DS-SLOP-24',
    group: 'warn',
    axis: 'hierarchy',
    blocker: false,
    weight: 1,
    title: 'Excessive ALL-CAPS tracked-out body or paragraph text',
    test: (ctx) => ctx.allCapsBody,
    fix: 'Use sentence case for prose and body text; reserve uppercase for short micro-labels.',
  },
  {
    id: 'DS-SLOP-25',
    group: 'slop',
    axis: 'practicality',
    blocker: true,
    weight: 2,
    title: 'Dead/no-op control (href="#", javascript:void(0), empty onClick)',
    test: (ctx) => ctx.deadControls,
    fix: 'Wire real navigation/handler logic or use a disabled state with an explanation.',
  },
  {
    id: 'DS-SLOP-26',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 3,
    title: 'OS High Contrast override disabled (forced-color-adjust: none)',
    test: (ctx) => ctx.forcedColorsDisabled,
    fix: 'Preserve system high-contrast colors; never disable forced-color-adjust on UI controls.',
  },
  {
    id: 'DS-SLOP-27',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 3,
    title: 'Focus outline removed (outline: none/0) without :focus-visible replacement',
    test: (ctx) => ctx.outlineRemovedNoFocus,
    fix: 'Always provide a visible >= 2px :focus-visible outline when resetting default outline.',
  },
  {
    id: 'DS-SLOP-28',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 3,
    title: 'Viewport zoom lock (user-scalable=no or maximum-scale=1)',
    test: (ctx) => ctx.viewportZoomLock,
    fix: 'Remove user-scalable=no and maximum-scale=1 to preserve WCAG pinch-zoom.',
  },
  {
    id: 'DS-SLOP-29',
    group: 'warn',
    axis: 'accessibility',
    blocker: false,
    weight: 2,
    title: 'overflow: hidden on interactive control container may clip focus rings',
    test: (ctx) => ctx.overflowHiddenControl,
    fix: 'Avoid overflow: hidden on buttons/inputs/tabs/nav containers or switch to overflow: clip.',
  },
  {
    id: 'DS-SLOP-30',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 2,
    title: 'Tiny interactive touch target < 24px (WCAG 2.2 SC 2.5.8)',
    test: (ctx) => ctx.tinyTouchTarget,
    fix: 'Ensure interactive controls have >= 24x24px hit area (>= 44x44px on mobile).',
  },
  {
    id: 'DS-SLOP-31',
    group: 'warn',
    axis: 'craft',
    blocker: false,
    weight: 2,
    title: 'Distracting decorative animation abuse (marquee, bounce, infinite non-loader)',
    test: (ctx) => ctx.distractingAnimation,
    fix: 'Restrict motion to purposeful state transitions; avoid bounce/marquee/infinite decor.',
  },
  {
    id: 'DS-SLOP-32',
    group: 'warn',
    axis: 'specificity',
    blocker: false,
    weight: 1,
    title: 'Generic non-descriptive CTA label ("Click here", "Submit", "Подробнее")',
    test: (ctx) => ctx.genericCtaLabel,
    fix: 'Use specific verb + object CTAs (e.g. "Сохранить отчёт", "Export CSV").',
  },
  {
    id: 'DS-SLOP-33',
    group: 'slop',
    axis: 'truthfulness',
    blocker: true,
    weight: 3,
    title: 'Unsafe DOM HTML injection sink (innerHTML/dangerouslySetInnerHTML/document.write)',
    test: (ctx) => ctx.unsafeHtmlSink,
    fix: 'Render with safe DOM APIs (textContent) or escaped template helpers.',
  },
  {
    id: 'DS-SLOP-34',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 2,
    title: '<img> element missing alt attribute',
    test: (ctx) => ctx.imgMissingAlt,
    fix: 'Add descriptive alt text or alt="" for purely decorative images.',
  },
  {
    id: 'DS-SLOP-35',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 3,
    title: 'Active content (<script>, on*=, javascript:) inside inline <svg>',
    test: (ctx) => ctx.unsafeInlineSvg,
    fix: 'Strip scripts, event handlers, and javascript: URIs from inline SVGs.',
  },
  {
    id: 'DS-A11Y-01',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 2,
    title: 'Missing :focus-visible style in CSS/HTML',
    test: (ctx) => ctx.noFocus,
    fix: 'Define high-contrast :focus-visible outline (>= 2px) using --df-focus-outline.',
  },
  {
    id: 'DS-A11Y-02',
    group: 'slop',
    axis: 'accessibility',
    blocker: true,
    weight: 2,
    title: 'Animations/transitions without prefers-reduced-motion',
    test: (ctx) => ctx.noReducedMotion,
    fix: 'Provide @media (prefers-reduced-motion: reduce) fallback.',
  },
  {
    id: 'DS-WARN-02',
    group: 'warn',
    axis: 'consistency',
    blocker: false,
    weight: 1,
    title: 'Off-scale spacing or magic z-index',
    test: (ctx) => ctx.offScaleSpacing + ctx.zIndexMagic,
    fix: 'Use 4px grid spacing and z tokens (0, 100, 200, 300, 400, 500, 600, 700).',
  },
];

export const RUBRIC_AXES = Object.freeze([
  'specificity',
  'hierarchy',
  'consistency',
  'originality',
  'craft',
  'accessibility',
  'truthfulness',
  'practicality',
]);

export const RUBRIC_AXIS_RULES = Object.freeze(
  RUBRIC_AXES.reduce((acc, axis) => {
    acc[axis] = SLOP_RULES.filter((r) => r.axis === axis).map((r) => r.id);
    return acc;
  }, {}),
);

const RULE_BY_ID = new Map(SLOP_RULES.map((r) => [r.id, r]));

export function computeIndependentRubric(findings = [], { contrastPass = true, contrastChecked = true } = {}) {
  const list = Array.isArray(findings) ? findings : [];
  const scores = {};
  for (const axis of RUBRIC_AXES) {
    scores[axis] = 4;
  }
  const seenPerAxis = new Map(RUBRIC_AXES.map((a) => [a, new Set()]));
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    const id = f.rule || f.rule_id;
    const rule = RULE_BY_ID.get(id);
    if (!rule) continue;
    const bucket = seenPerAxis.get(rule.axis);
    if (!bucket || bucket.has(id)) continue;
    bucket.add(id);
    const isBlocker =
      typeof f.blocker === 'boolean'
        ? f.blocker
        : f.severity !== undefined && f.severity !== null
          ? f.severity === 'blocker'
          : rule.blocker === true;
    const penalty = isBlocker ? 2 : 1;
    scores[rule.axis] = Math.max(0, scores[rule.axis] - penalty);
  }
  if (!contrastPass) {
    scores.accessibility = Math.min(scores.accessibility, 1);
  } else if (contrastChecked === false) {
    scores.accessibility = Math.min(scores.accessibility, 3);
  }
  if (list.some((f) => f && (f.rule || f.rule_id) === 'DS-SLOP-08')) {
    scores.truthfulness = 0;
  }
  for (const axis of RUBRIC_AXES) {
    const n = Number(scores[axis]);
    scores[axis] = Number.isFinite(n) ? Math.max(0, Math.min(4, n)) : 0;
  }
  return scores;
}

function stripCssComments(s) {
  return String(s || '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function applyBidiSafeSuppression(rawCss) {
  const lines = String(rawCss || '').split('\n');
  const strippedLines = [];
  const bidiCommentLines = [];
  let inComment = false;
  let commentHasBidi = false;

  for (const line of lines) {
    let out = '';
    let lineHasBidi = false;
    let i = 0;
    while (i < line.length) {
      if (inComment) {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          if (/bidi-safe/i.test(line.slice(i))) commentHasBidi = true;
          i = line.length;
        } else {
          if (/bidi-safe/i.test(line.slice(i, end))) commentHasBidi = true;
          inComment = false;
          if (commentHasBidi) lineHasBidi = true;
          commentHasBidi = false;
          out += ' ';
          i = end + 2;
        }
      } else {
        const start = line.indexOf('/*', i);
        if (start === -1) {
          out += line.slice(i);
          i = line.length;
        } else {
          out += line.slice(i, start);
          inComment = true;
          i = start + 2;
        }
      }
    }
    strippedLines.push(out);
    bidiCommentLines.push(lineHasBidi);
  }

  const suppressed = new Array(lines.length).fill(false);
  for (let li = 0; li < lines.length; li++) {
    if (!bidiCommentLines[li]) continue;
    if (strippedLines[li].trim() !== '') {
      // Inline `/* bidi-safe */` suppresses its own declaration line.
      suppressed[li] = true;
    } else {
      // Standalone `/* bidi-safe */` suppresses the next non-empty code line.
      let next = li + 1;
      while (next < lines.length && strippedLines[next].trim() === '') next++;
      if (next < lines.length) suppressed[next] = true;
    }
  }
  return strippedLines.map((line, idx) => (suppressed[idx] ? '' : line)).join('\n');
}

function extractCssDeclarationValues(cssText) {
  const text = String(cssText || '');
  const values = [];
  let braceDepth = 0;
  let parenDepth = 0;
  let quote = '';
  let inValue = false;
  let valueStart = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      i++;
      continue;
    }
    if (parenDepth === 0) {
      if (ch === '{') {
        braceDepth++;
        inValue = false;
        i++;
        continue;
      }
      if (ch === '}') {
        if (inValue && braceDepth > 0) values.push(text.slice(valueStart, i));
        inValue = false;
        if (braceDepth > 0) braceDepth--;
        i++;
        continue;
      }
      if (ch === ':' && braceDepth > 0 && !inValue) {
        inValue = true;
        valueStart = i + 1;
        i++;
        continue;
      }
      if (ch === ';') {
        if (inValue && braceDepth > 0) values.push(text.slice(valueStart, i));
        inValue = false;
        i++;
        continue;
      }
    }
    i++;
  }
  if (inValue && valueStart < text.length) values.push(text.slice(valueStart));
  return values;
}

function maskCssFunctionCalls(value, names) {
  const text = String(value || '');
  const re = new RegExp(`\\b(?:${names.join('|')})\\s*\\(`, 'gi');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    let j = m.index + m[0].length;
    let depth = 1;
    while (j < text.length && depth > 0) {
      if (text[j] === '(') depth++;
      else if (text[j] === ')') depth--;
      j++;
    }
    out += `${text.slice(last, start)} `;
    last = j;
    re.lastIndex = j;
  }
  return out + text.slice(last);
}

function countColorLiteralsInValue(rawValue) {
  let value = String(rawValue || '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
  value = maskCssFunctionCalls(value, ['url']);
  value = stripCssComments(value);

  let count = 0;
  const fnRe = /\b(?:rgba?|hsla?)\s*\(/gi;
  let m;
  while ((m = fnRe.exec(value)) !== null) {
    const start = m.index + m[0].length;
    let j = start;
    let depth = 1;
    while (j < value.length && depth > 0) {
      if (value[j] === '(') depth++;
      else if (value[j] === ')') depth--;
      j++;
    }
    const inner = value.slice(start, depth === 0 ? j - 1 : j);
    // Skip tokenized color expressions like rgb(var(--df-accent-rgb)).
    if (!/\bvar\s*\(/i.test(inner)) count++;
    fnRe.lastIndex = j;
  }

  const withoutVar = maskCssFunctionCalls(value, ['var']);
  const hexRe = /#(?:[0-9a-fA-F]{3,8})(?![0-9a-fA-F_-])/g;
  count += (withoutVar.match(hexRe) || []).length;
  return count;
}

function hasEyebrowSpamMarkup(markup) {
  if (!markup) return false;
  for (const m of markup.matchAll(/\bclass(?:Name)?\s*=\s*["']([^"']*)["']/gi)) {
    const cls = m[1] || '';
    if (/\beyebrow\b/i.test(cls) && /\buppercase\b/i.test(cls) && /\btracking-/i.test(cls)) return true;
  }
  return false;
}

function hasAllCapsBodyMarkup(markup) {
  if (!markup) return false;
  for (const m of markup.matchAll(/<(?:p|div)\b[^>]*>/gi)) {
    const clsMatch = /\bclass(?:Name)?\s*=\s*["']([^"']*)["']/i.exec(m[0]);
    if (clsMatch && /\buppercase\b/i.test(clsMatch[1]) && /\btracking-widest\b/i.test(clsMatch[1])) {
      return true;
    }
  }
  return false;
}

function parseCssBlocks(css) {
  const blocks = [];
  const src = stripCssComments(css);
  const re = /([^{}@][^{}]*)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const selector = m[1].trim();
    const body = m[2].trim();
    if (selector && body) blocks.push({ selector, body });
  }
  return blocks;
}

const INTERACTIVE_SELECTOR_RE =
  /(?:^|[\s,>+~])(?:button|a|input|select|textarea|summary|\.(?:btn|button|tab|chip-btn|icon-btn|control)|\[role=["'](?:button|link|tab|checkbox|radio|switch)["']\])(?=$|[\s,.:#\[>+~])/i;

const INTERACTIVE_CONTAINER_RE =
  /(?:^|[\s,>+~])(?:button|\.btn|\.button|\.input|\.tabs|\.nav|\.control|\[role=["'](?:button|tablist|navigation)["']\])(?=$|[\s,.:#\[>+~])/i;

const NUMERIC_SELECTOR_RE =
  /(?:\.kpi-value|\.metric-value|\.stat-value|\.price\b|td\.num\b|th\.num\b|table\.data\b|\.data-table\b)/i;

const BODY_SELECTOR_RE = /(?:^|[\s,>+~])(?:body|p|article|main|\.body|\.prose|\.copy)(?=$|[\s,.:#\[>+~])/i;

const LOADER_SELECTOR_RE = /(?:spin|spinner|loader|loading|skeleton|shimmer|pulse-dot|progress)/i;

function countCardNestingOverflow(markup) {
  if (!markup) return 0;
  const tagRe = /<(\/?)(div|section|article|aside|main)\b([^>]*)>/gi;
  const stack = [];
  let maxCardDepth = 0;
  let overflows = 0;
  let m;
  while ((m = tagRe.exec(markup)) !== null) {
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.splice(i);
          break;
        }
      }
      continue;
    }
    if (/\/\s*$/.test(attrs)) continue;
    const clsMatch = /\bclass(?:Name)?\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const cls = clsMatch ? clsMatch[1] : '';
    const tokens = cls.split(/\s+/).filter(Boolean);
    const isCard = tokens.some((t) => /^(?:card|panel|kpi-card|surface-card)$/i.test(t));
    stack.push({ tag, isCard });
    const cardDepth = stack.reduce((acc, item) => acc + (item.isCard ? 1 : 0), 0);
    if (cardDepth > maxCardDepth) maxCardDepth = cardDepth;
    if (isCard && cardDepth > 2) overflows++;
  }
  return overflows;
}

function countUnisolatedBidi(markup) {
  if (!markup) return 0;
  let hits = 0;
  const rtlRe = /<([a-z0-9-]+)\b[^>]*\bdir\s*=\s*["']rtl["'][^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = rtlRe.exec(markup)) !== null) {
    const inner = m[2]
      .replace(/<bdi\b[^>]*>[\s\S]*?<\/bdi>/gi, '')
      .replace(/<[a-z0-9-]+\b[^>]*\bdir\s*=\s*["']ltr["'][^>]*>[\s\S]*?<\/[a-z0-9-]+>/gi, '');
    if (/<code\b/i.test(inner)) hits++;
    const textOnly = inner.replace(/<[^>]+>/g, ' ').replace(/\$\{[^}]*\}/g, ' ');
    if (/(?:\b\d{1,3}(?:\.\d{1,3}){3}\b|https?:\/\/\S+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i.test(textOnly)) {
      hits++;
    }
  }
  return hits;
}

function countPillSpam(markup) {
  if (!markup) return 0;
  const runRe = /(?:<span\b[^>]*\bclass(?:Name)?\s*=\s*["'][^"']*\b(?:pill|badge)\b[^"']*["'][^>]*>[^<]*<\/span>\s*){4,}/gi;
  return (markup.match(runRe) || []).length;
}

function countTinyTouchTargets(blocks) {
  let hits = 0;
  for (const b of blocks) {
    if (/::?(?:before|after)\b/i.test(b.selector)) continue;
    if (!INTERACTIVE_SELECTOR_RE.test(b.selector)) continue;
    const sizeMatches = [...b.body.matchAll(/(?:^|[;\s])(?:min-)?(?:width|height|inline-size|block-size)\s*:\s*(\d*\.?\d+)px\b/gi)];
    for (const sm of sizeMatches) {
      const px = parseFloat(sm[1]);
      if (px > 0 && px < 24) hits++;
    }
  }
  return hits;
}

function countRawFontSizeAbuse(css) {
  if (!css) return 0;
  const noVars = css.replace(/var\(\s*--df-type-[a-z0-9-]+(?:\s*,[^)]*)?\)/gi, 'VAR_TYPE');
  const matches = [...noVars.matchAll(/(?:^|[;{\s])font-size\s*:\s*(\d*\.?\d+)px\b/gi)].map((m) => parseFloat(m[1]));
  const extreme = matches.filter((px) => px < 11 || px > 96).length;
  return extreme + (matches.length >= 3 ? matches.length - 2 : 0);
}

function countUnsafeInlineSvg(markup) {
  if (!markup) return 0;
  const svgs = markup.match(/<svg\b[\s\S]*?<\/svg>/gi) || [];
  let hits = 0;
  for (const svg of svgs) {
    if (/<script\b|\son[a-z]+\s*=|javascript:/i.test(svg)) hits++;
  }
  return hits;
}

function countImgMissingAlt(markup) {
  if (!markup) return 0;
  const imgs = markup.match(/<img\b[^>]*>/gi) || [];
  return imgs.filter((tag) => !/\balt\s*=/i.test(tag)).length;
}

function countEmojiButtonIcons(markup) {
  if (!markup) return 0;
  let hits = 0;
  for (const m of markup.matchAll(/<(button|a)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const inner = m[2].replace(/<[^>]+>/g, ' ');
    if (BUTTON_EMOJI_RE.test(inner)) hits++;
  }
  return hits;
}

export function extractLintContext(source, file = 'snippet.html') {
  const ext = path.extname(file).toLowerCase();
  const isCss = ext === '.css';
  const isHtml = ext === '.html' || ext === '.htm';
  const isJs = ['.js', '.mjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte'].includes(ext);

  const authoredCss = isHtml
    ? [...source.matchAll(/<style(?![^>]*id="df-tokens")[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n')
    : '';
  const rawCss = isCss ? source : authoredCss;
  const css = stripCssComments(rawCss);
  const blocks = parseCssBlocks(css);
  const markup = isHtml
    ? source.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
    : (isJs ? source : '');
  const jsCode = isJs
    ? source
    : [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  const all = [css, markup, jsCode].join('\n');

  const declarationValues = extractCssDeclarationValues(css);
  const hardcodedHex = declarationValues.reduce((sum, val) => sum + countColorLiteralsInValue(val), 0);

  const gradientPurple =
    /linear-gradient\([^)]*(?:#(?:8b5cf6|7c3aed|a855f7|9333ea|6d28d9|c026d3|d946ef|e879f9)|violet|purple|fuchsia|indigo)/i.test(all) ||
    /from-(?:purple|violet|fuchsia|indigo)-\d+[^"]*to-(?:pink|purple|violet|fuchsia|indigo)-\d+/i.test(all) ||
    PURPLE_HEX_RE.test(css);

  const glowBlobs =
    (/\b(?:glow-orb|ambient-blob|hero-blob|bg-orb|gradient-blob)\b/i.test(all) ? 1 : 0) +
    ([...css.matchAll(/filter\s*:\s*[^;}]*blur\(\s*(\d+)px\s*\)/gi)].filter((m) => parseInt(m[1], 10) >= 32).length);

  const cardNestingOverflow = countCardNestingOverflow(markup);

  const genericFeatureGrid =
    (/\b(?:feature-card|features-grid|feature-grid)\b/i.test(all) &&
      /\b(?:Lightning Fast|AI-Powered|Bank-Grade Security|Enterprise Ready|Seamless Integration)\b/i.test(all))
      ? 1
      : 0;

  const emojiIcons =
    countEmojiButtonIcons(markup) +
    (markup
      .replace(/<(?:button|a)\b[^>]*>[\s\S]*?<\/(?:button|a)>/gi, ' ')
      .match(new RegExp(`<span[^>]*class=["'][^"']*icon[^"']*["'][^>]*>[^<]*${EMOJI_RE.source}`, 'gu')) || []).length;

  const hasControlSelector = blocks.some((b) => INTERACTIVE_SELECTOR_RE.test(b.selector));
  const hasControlState = /:hover|:active|:disabled|\[aria-disabled/i.test(css);
  const missingControlStates = (isCss || isHtml) && hasControlSelector && !hasControlState ? 1 : 0;

  const lorem = /\blorem ipsum\b/i.test(all) || /\bdolor sit amet\b/i.test(all);
  const fakeMetrics = /\b(?:99\.99%\s*uptime|10,000\+\s*(?:users|customers)|million(?:s)? of (?:users|customers))\b/i.test(all) ? 1 : 0;

  const blurHits = (css.match(/backdrop-filter\s*:\s*[^;}]*blur/gi) || []).length;
  const hasReducedTransparency = /prefers-reduced-transparency/i.test(css);
  const unsafeGlass = blurHits > 0 && !hasReducedTransparency ? blurHits : 0;

  const cssSafeBidi = applyBidiSafeSuppression(rawCss);
  const physicalCss = (cssSafeBidi.match(/(?:^|[;{\s])(?:margin-left|margin-right|padding-left|padding-right|border-left|border-right)\s*:|text-align\s*:\s*(?:left|right)\b/gi) || []).length;

  const inlineStyle = (markup.match(/\sstyle\s*=\s*["'][^"']+["']/gi) || []).length;
  const inlineHandler = (markup.match(/\son[a-z]+\s*=\s*["'][^"']+["']/gi) || []).length;

  const rawFontSizeAbuse = countRawFontSizeAbuse(css);

  const hasNumericSelector = blocks.some((b) => NUMERIC_SELECTOR_RE.test(b.selector));
  const missingTabularNums = (isCss || isHtml) && hasNumericSelector && !/tabular-nums/i.test(css) ? 1 : 0;

  const unisolatedBidi = countUnisolatedBidi(markup);
  const pillSpam = countPillSpam(markup);
  const bloatedHero = (/\bhero\b/i.test(all) && /min-(?:height|block-size)\s*:\s*100vh\b/i.test(css)) ? 1 : 0;

  const hasHeavyShadow = /box-shadow\s*:\s*[^;}]*\b(?:1[6-9]|[2-9]\d)px\b/i.test(css);
  const hasGradient = /(?:linear|radial)-gradient\(/i.test(css);
  const decorStacking = blurHits > 0 && hasHeavyShadow && hasGradient ? 1 : 0;

  const primitiveVarLeak = (all.match(/var\(\s*--df-(?:primitive|p)-/g) || []).length;
  const bypassPattern = /\b(?:CustomButton|Modal2|NewCard2)\b|eslint-disable.*(?:design|slop)/i.test(all) ? 1 : 0;
  const transitionAll = (css.match(/transition\s*:\s*all\b/gi) || []).length;
  const clickableDiv = (markup.match(/<(?:div|span)[^>]*\bon(?:click|Click)\b(?![^>]*\brole=)/g) || []).length;
  const copyStopWords = /(?:next-gen\s+AI-powered|синергия|революционн(?:ый|ая|ое)|бесшовн(?:ый|ая|ое))/iu.test(all) ? 1 : 0;

  const tailwindArbitraryHex = (all.match(/\b(?:bg|text|border|ring|from|to|via)-\[#[0-9a-fA-F]{3,8}\]/g) || []).length;
  const tailwindPaletteBypass = (all.match(/\b(?:bg|text|border)-(?:slate|gray|zinc|neutral|stone|purple|violet|indigo|fuchsia|pink)-[1-9]00\b/g) || []).length;

  const eyebrowSpam =
    (blocks.some((b) => /\beyebrow\b/i.test(b.selector) && /text-transform\s*:\s*uppercase/i.test(b.body) && /letter-spacing\s*:\s*(?:0?\.[0-9]+|[1-9])/i.test(b.body)) ||
      hasEyebrowSpamMarkup(markup))
      ? 1
      : 0;

  const allCapsBody =
    (blocks.some((b) => BODY_SELECTOR_RE.test(b.selector) && /text-transform\s*:\s*uppercase/i.test(b.body) && /letter-spacing\s*:/i.test(b.body)) ||
      hasAllCapsBodyMarkup(markup))
      ? 1
      : 0;

  const deadControls =
    (markup.match(/\bhref\s*=\s*["'](?:#|javascript\s*:\s*void\(0\))["']/gi) || []).length +
    (markup.match(/\bonClick\s*=\s*\{\s*\(\s*\)\s*=>\s*\{\s*\}\s*\}/g) || []).length;

  const forcedColorsDisabled = (css.match(/forced-color-adjust\s*:\s*none\b/gi) || []).length;

  const hasOutlineRemoved = /outline\s*:\s*(?:none|0(?:px)?)\b/i.test(css);
  const hasFocusVisible = /:focus-visible/i.test(css);
  const outlineRemovedNoFocus = hasOutlineRemoved && !hasFocusVisible ? 1 : 0;

  const viewportZoomLock = /<meta\b[^>]*name\s*=\s*["']viewport["'][^>]*(?:user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\.0)?\b)/i.test(markup) ? 1 : 0;

  const overflowHiddenControl = blocks.filter((b) => INTERACTIVE_CONTAINER_RE.test(b.selector) && /overflow\s*:\s*hidden\b/i.test(b.body)).length;

  const tinyTouchTarget = countTinyTouchTargets(blocks);

  const distractingAnimation =
    (/<marquee\b/i.test(markup) ? 1 : 0) +
    (all.match(/\banimate-(?:bounce|ping)\b/g) || []).length +
    blocks.filter((b) => !LOADER_SELECTOR_RE.test(b.selector) && /animation\s*:[^;}]*\binfinite\b/i.test(b.body)).length;

  const genericCtaLabel = (markup.match(/<(?:button|a)\b[^>]*>\s*(?:Click here|Submit|Learn more|Нажмите здесь|Подробнее)\s*<\/(?:button|a)>/giu) || []).length;

  const unsafeHtmlSink = (jsCode.match(/\.(?:innerHTML|outerHTML)\s*=|\bdangerouslySetInnerHTML\b|\bdocument\.write\s*\(/g) || []).length;

  const imgMissingAlt = countImgMissingAlt(markup);
  const sourceNoHtmlComments = source.replace(/<!--[\s\S]*?-->/g, '');
  const unsafeInlineSvg = countUnsafeInlineSvg(isHtml ? sourceNoHtmlComments : markup);

  const noFocus = (isHtml || isCss) && css.length > 0 && !hasFocusVisible ? 1 : 0;
  const hasAnim = /@keyframes|animation\s*:|transition\s*:/i.test(css);
  const noReducedMotion = hasAnim && !/prefers-reduced-motion/i.test(css) ? 1 : 0;

  const cssNoVars = css.replace(/var\(\s*--[a-z0-9-]+(?:\s*,[^)]*)?\)/gi, 'var');
  const spacing = [...cssNoVars.matchAll(/(?:^|[;{\s])(?:margin|padding|gap|row-gap|column-gap)(?:-(?:inline|block|top|bottom|start|end))?\s*:\s*([^;}]+)/gi)]
    .flatMap((m) => [...m[1].matchAll(/(-?\d*\.?\d+)px/g)].map((n) => Math.abs(parseFloat(n[1]))))
    .filter((n) => n > 0);
  const offScaleSpacing = spacing.filter((n) => n % 4 !== 0 && n !== 1 && n !== 2).length;
  const zIndexMagic = [...css.matchAll(/z-index\s*:\s*(\d+)/gi)]
    .map((m) => parseInt(m[1], 10))
    .filter((n) => ![0, 100, 200, 300, 400, 500, 600, 700].includes(n)).length;

  return {
    hardcodedHex,
    gradientPurple: gradientPurple ? 1 : 0,
    glowBlobs,
    cardNestingOverflow,
    genericFeatureGrid,
    emojiIcons,
    missingControlStates,
    lorem: lorem ? 1 : 0,
    fakeMetrics,
    unsafeGlass,
    physicalCss,
    inlineStyle,
    inlineHandler,
    rawFontSizeAbuse,
    missingTabularNums,
    unisolatedBidi,
    pillSpam,
    bloatedHero,
    decorStacking,
    primitiveVarLeak,
    bypassPattern,
    transitionAll,
    clickableDiv,
    copyStopWords,
    tailwindArbitraryHex,
    tailwindPaletteBypass,
    eyebrowSpam,
    allCapsBody,
    deadControls,
    forcedColorsDisabled,
    outlineRemovedNoFocus,
    viewportZoomLock,
    overflowHiddenControl,
    tinyTouchTarget,
    distractingAnimation,
    genericCtaLabel,
    unsafeHtmlSink,
    imgMissingAlt,
    unsafeInlineSvg,
    noFocus,
    noReducedMotion,
    offScaleSpacing,
    zIndexMagic,
  };
}
