export const STATUSLINE_MODES = Object.freeze(['minimal', 'compact', 'full']);
const MODE_SET = new Set(STATUSLINE_MODES);

// Matches ANSI CSI/OSC escape sequences and C0/C1 control chars (preserving spaces).
const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const CTRL_CHAR_RE = /[\x00-\x1F\x7F-\x9F]/g;

/**
 * Strips ANSI escape sequences and control characters to block terminal escape injection (IMP-0239).
 */
export function stripAnsiControls(text) {
  return String(text ?? '')
    .replace(ANSI_ESCAPE_RE, '')
    .replace(CTRL_CHAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formats an honest, NO_COLOR-safe statusline strictly enforcing mode allowlist
 * and preserving unpriced costs as `N/A` (never `$0.00`) (IMP-0239).
 */
export function formatSafeStatusline({
  mode = 'compact',
  label = '',
  tokens = 0,
  costUsd = null,
  noColor = false,
  ledgerReadFailed = false,
} = {}) {
  const safeMode = MODE_SET.has(String(mode || '').trim().toLowerCase())
    ? String(mode).trim().toLowerCase()
    : 'compact';
  const safeLabel = stripAnsiControls(label).slice(0, 64) || 'df';
  const safeTokens = Number.isFinite(Number(tokens)) && Number(tokens) >= 0 ? Math.floor(Number(tokens)) : 0;
  const hasPrice = typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd >= 0;
  const costText = hasPrice ? `$${costUsd.toFixed(2)}` : 'N/A';
  const warnTag = ledgerReadFailed === true ? ' [LEDGER_ERR]' : '';

  let text = '';
  if (safeMode === 'minimal') {
    text = `${safeLabel} ${costText}${warnTag}`;
  } else if (safeMode === 'full') {
    text = `${safeLabel} | tokens=${safeTokens} | cost=${costText} | color=${noColor ? 'off' : 'plain'}${warnTag}`;
  } else {
    text = `${safeLabel} ${safeTokens}tok ${costText}${warnTag}`;
  }
  return {
    mode: safeMode,
    noColor: Boolean(noColor),
    costUsd: hasPrice ? costUsd : null,
    ledgerReadFailed: Boolean(ledgerReadFailed),
    text: stripAnsiControls(text),
  };
}

/**
 * Plain-ASCII gain bar for terminal/screen-reader parity (IMP-0239).
 */
export function renderPlainAsciiGainBar(ratio, width = 16) {
  const w = Math.max(4, Math.min(40, Math.floor(Number(width) || 16)));
  const r = Number.isFinite(Number(ratio)) ? Math.max(0, Math.min(1, Number(ratio))) : 0;
  const filled = Math.round(r * w);
  return `[${'#'.repeat(filled)}${'-'.repeat(w - filled)}]`;
}
