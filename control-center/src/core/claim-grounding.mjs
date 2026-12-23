/**
 * Deterministic local-first Claim Grounding & Prohibition Rescue guard.
 * Inspired by WiseYaroslav28/crossmem (MIT). Pure ES2022 (zero node:* imports).
 * Validates high-impact mode/release/duration claims in summaries against original
 * source text and rescues uncovered user prohibitions or numeric limits.
 */

const MAX_TEXT_CHARS = 128_000;
const MAX_LINE_CHARS = 4_096;
const CONTEXT_BEFORE_CHARS = 160;
const CONTEXT_AFTER_CHARS = 160;
const PREFIX_WINDOW_CHARS = 80;
const SUFFIX_WINDOW_CHARS = 120;

const MODE_PATTERNS = Object.freeze({
  automatic: /(?<![\p{L}\p{N}_])(?:automatic(?:ally)?|automated|автоматическ\p{L}*|автоматом|автоматизирован\p{L}*)(?![\p{L}\p{N}_])/giu,
  manual: /(?<![\p{L}\p{N}_])(?:manually|вручную|в ручном режиме|by hand)(?![\p{L}\p{N}_])/giu,
  released: /(?<![\p{L}\p{N}_])(?:deployed|shipped|released|выкачен[оаы]?|выпущен[оаы]?|разв[её]рнут[оаы]?|запущен[оаы]? в (?:продакшен|промышленную эксплуатацию))(?![\p{L}\p{N}_])/giu,
});

const DURATION_RE = /(?<![\p{L}\p{N}_.-])(\d{1,12}(?:[.,]\d{1,6})?)\s*(days?|день|дня|дней|сутки|суток|hours?|час(?:а|ов)?|minutes?|минут(?:а|ы|у)?|seconds?|секунд(?:а|ы|у)?)(?![\p{L}\p{N}_])/giu;
const NEGATED_PREFIX_RE = /(?:^|\s)(?:not|never|не|без|нет|никакой|unconfirmed|without)(?:\s+\p{L}+){0,2}\s*$/iu;
const UNCERTAIN_RE = /(?:^|\s)(?:неизвестно|неясно|не указано|не определено|не подтверждено|не оговорено|unspecified|unknown|unconfirmed|not specified|unclear)(?!\p{L})/iu;
const NEG_RELEASE_RU_RE = /(?:в (?:прод(?:акшен)?|промышленную эксплуатацию)\s+(?:ещ[её]\s+)?не (?:запускали|выкатывали|выпускали|вводили|запущен\p{L}*)|промышленный запуск (?:ещ[её] )?не (?:выполнен|состоялся|проводился)|не (?:запускали|выпускали|выкатывали) в (?:прод(?:акшен)?|промышленную эксплуатацию))(?!\p{L})/iu;

const DECLINED_EXT_RU_RE = /^\s*[,—]\s*(?:предлагали\s+)?(?:продл(?:ить|евать)|увеличить)\s+до\s+(\d{1,12}(?:[.,]\d{1,6})?)(?:\s+предлагали)?\s*,?\s*(?:но\s+)?(?:отказались|отклонили|не\s+согласовали|не\s+утвердили)(?!\p{L})/iu;
const DECLINED_EXT_EN_RE = /^\s*[,;—–-]\s*(?:we\s+)?(?:proposed|suggested|considered)\s+(?:extending|increasing)\s+(?:it\s+)?to\s+(\d{1,12}(?:[.,]\d{1,6})?)(?:\s+(?:days?|hours?|minutes?|seconds?))?\s*[,—–-]?\s*(?:but\s+)?(?:was\s+)?(?:rejected|declined|turned\s+down|did\s+not\s+(?:approve|accept)|not\s+(?:approved|accepted))(?![\p{L}\p{N}_])/iu;
const DECLINED_AFTER_RE = /^\s*(?:предлагали\s*)?[,;—–-]?\s*(?:но\s+|but\s+)?(?:(?:was|were)\s+)?(?:отклон[её]н\p{L}*|отклонили|отказались|не\s+(?:согласован\p{L}*|принят\p{L}*|утвержд[её]н\p{L}*)|rejected|declined|turned\s+down|not\s+(?:approved|accepted|agreed)|did\s+not\s+(?:approve|accept))(?!\p{L})/iu;
const DECLINED_BEFORE_RE = /(?:отклон[её]н\p{L}*|отклонили|отказались\s+от|rejected|declined|turned\s+down|not\s+(?:approved|accepted))\s+(?:\p{L}+\s+){0,8}(?:до|to)\s*$/iu;
const CONDITIONAL_RELEASE_RE = /\b(?:if|when|will be|could be|to be)\s*$/iu;

const PROHIBITION_RE = /(?<![\p{L}\p{N}_])(?:никогда|нельзя|запре(?:т|щ)\p{L}*|не\s+(?:удал|трог|измен|выклад|публик|отправ|передав|запуска(?:ть|й(?:те)?)|пуш)\p{L}*|never|must not|do not|forbid\p{L}*|prohibit\p{L}*|don't|cannot)(?!\p{L})/iu;
const PAST_NEG_ACTION_RE = /(?:не\s+запуска(?:ли?|ла|ло)|не\s+удаля(?:ли?|ла|ло))(?!\p{L})/iu;
// Strictly bounded numeric repetition to prevent quadratic backtracking on adversarial inputs like "1,1,1,...x".
const MEASURE_RE = /(?<![\p{L}\p{N}_])\d{1,12}(?:[.,:]\d{1,6}){0,2}(?=\s*(?:дн|сут|сек|мин|час|мс|задан|задач|поток|раз\b|%|days?|hours?|minutes?|seconds?|workers?|jobs?|kib|mib|bytes?|байт))/giu;
const TERM_RE = /[\p{L}\p{N}_-]+/gu;

function clampInputText(text) {
  const s = String(text || '');
  return s.length > MAX_TEXT_CHARS ? s.slice(0, MAX_TEXT_CHARS) : s;
}

function splitIntoBoundedWindows(text, maxWin = MAX_LINE_CHARS, overlap = 256) {
  if (text.length <= maxWin) return [text];
  const step = Math.max(1, maxWin - overlap);
  const windows = [];
  for (let i = 0; i < text.length; i += step) {
    windows.push(text.slice(i, i + maxWin));
    if (i + maxWin >= text.length) break;
  }
  return windows;
}

function normalizeUnit(unit) {
  if (/^(?:d|д|сут)/iu.test(unit)) return 'day';
  if (/^(?:h|ч)/iu.test(unit)) return 'hour';
  if (/^(?:m|м)/iu.test(unit)) return 'minute';
  return 'second';
}

function isStatedAsDeclined(line, start, end) {
  const after = line.slice(end, Math.min(line.length, end + CONTEXT_AFTER_CHARS));
  const before = line.slice(Math.max(0, start - CONTEXT_BEFORE_CHARS), start);
  return DECLINED_AFTER_RE.test(after) || DECLINED_BEFORE_RE.test(before);
}

function extractDeclinedExtensionAmount(afterSlice) {
  const ru = DECLINED_EXT_RU_RE.exec(afterSlice);
  if (ru?.[1]) return ru[1].replace(',', '.');
  const en = DECLINED_EXT_EN_RE.exec(afterSlice);
  if (en?.[1]) return en[1].replace(',', '.');
  return null;
}

export function extractLiteralClaims(text, { evidence = false } = {}) {
  const out = new Set();
  for (const part of clampInputText(text).split(/(?<=[.!?。！？])\s+|[\n;]+/u)) {
    const trimmedPart = part.trim();
    if (!trimmedPart || /[?？]$/u.test(trimmedPart)) continue;
    for (const line of splitIntoBoundedWindows(trimmedPart)) {
      if (!line) continue;

      for (const m of line.matchAll(DURATION_RE)) {
        const amount = m[1].replace(',', '.');
        const kind = normalizeUnit(m[2]);
        const end = m.index + m[0].length;
        const key = `duration:${kind}:${amount}`;
        out.add(isStatedAsDeclined(line, m.index, end) ? `${key}:declined` : key);
        if (evidence) {
          const proposed = extractDeclinedExtensionAmount(line.slice(end, Math.min(line.length, end + CONTEXT_AFTER_CHARS)));
          if (proposed) out.add(`duration:${kind}:${proposed}:declined`);
        }
      }

      if (UNCERTAIN_RE.test(line)) continue;
      if (NEG_RELEASE_RU_RE.test(line)) out.add('released:negative');

      for (const [kind, pattern] of Object.entries(MODE_PATTERNS)) {
        pattern.lastIndex = 0;
        for (const m of line.matchAll(pattern)) {
          const prefix = line.slice(Math.max(0, m.index - PREFIX_WINDOW_CHARS), m.index);
          if (kind === 'released' && CONDITIONAL_RELEASE_RE.test(prefix)) continue;
          const suffix = line.slice(m.index + m[0].length, Math.min(line.length, m.index + m[0].length + SUFFIX_WINDOW_CHARS));
          const isNeg = NEGATED_PREFIX_RE.test(prefix)
            || /^\s+(?:не\s+|is not\s+)/iu.test(suffix);
          out.add(`${kind}:${isNeg ? 'negative' : 'positive'}`);
        }
      }
    }
  }
  return out;
}

export function createClaimGuard(sourceText) {
  const supported = extractLiteralClaims(sourceText, { evidence: true });
  return function checkSummaryClaims(summaryText) {
    const missing = new Set();
    for (const key of extractLiteralClaims(summaryText, { evidence: false })) {
      if (!supported.has(key)) missing.add(key.split(':')[0]);
    }
    return [...missing].sort();
  };
}

export function rescueUncoveredProhibitions(sourceText, summaryText, { maxItems = 8 } = {}) {
  const summaryLines = clampInputText(summaryText).trim();
  const sumTerms = new Set((summaryLines.toLowerCase().match(TERM_RE) || []));
  const sumHasBan = PROHIBITION_RE.test(summaryLines);
  const seen = new Set();
  const rescued = [];

  for (const raw of clampInputText(sourceText).split(/(?<=[.!?。！？])\s+|\n+/u)) {
    if (rescued.length >= maxItems) break;
    const trimmedRaw = raw.trim();
    if (!trimmedRaw || /[?？]$/u.test(trimmedRaw)) continue;
    for (const line of splitIntoBoundedWindows(trimmedRaw)) {
      if (rescued.length >= maxItems) break;
      if (!line || seen.has(line)) continue;

      const isProhibition = PROHIBITION_RE.test(line) && !PAST_NEG_ACTION_RE.test(line);
      MEASURE_RE.lastIndex = 0;
      const measures = line.match(MEASURE_RE) || [];
      if (!isProhibition && measures.length === 0) continue;

      const words = (line.toLowerCase().match(TERM_RE) || []).filter((w) => w.length >= 4 || /^\d/.test(w));
      if (words.length === 0) continue;
      const anchors = words.filter((w) => /^\d/.test(w));
      const anchorsCovered = anchors.every((a) => sumTerms.has(a));
      const overlap = words.reduce((acc, w) => acc + Number(sumTerms.has(w)), 0);
      const covered = (!isProhibition || sumHasBan) && anchorsCovered && overlap >= words.length * 0.6;
      if (covered) continue;

      seen.add(line);
      rescued.push({
        kind: isProhibition ? 'prohibition' : 'limit',
        text: line.length > 220 ? `${line.slice(0, 219)}…` : line,
      });
    }
  }
  return rescued;
}
