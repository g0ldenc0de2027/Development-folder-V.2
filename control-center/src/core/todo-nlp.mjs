/**
 * Pure ES2022 RU/EN NLP quick-capture parser & date/recurrence helpers.
 * Zero node:* imports so both Node backend and browser UI bundle share exact behavior.
 */

export function toLocalIsoDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return toLocalIsoDate(new Date());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDateParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return { year, month, day, date: dt };
}

export function addDaysToIsoDate(iso, days) {
  const parts = parseIsoDateParts(iso);
  if (!parts) return null;
  const dt = new Date(parts.year, parts.month - 1, parts.day + days);
  return toLocalIsoDate(dt);
}

const WEEKDAY_MAP = new Map([
  ['пн', 1], ['пон', 1], ['понедельник', 1], ['mon', 1], ['monday', 1],
  ['вт', 2], ['вторник', 2], ['tue', 2], ['tuesday', 2],
  ['ср', 3], ['среда', 3], ['среду', 3], ['wed', 3], ['wednesday', 3],
  ['чт', 4], ['четверг', 4], ['thu', 4], ['thursday', 4],
  ['пт', 5], ['пятница', 5], ['пятницу', 5], ['fri', 5], ['friday', 5],
  ['сб', 6], ['суббота', 6], ['субботу', 6], ['sat', 6], ['saturday', 6],
  ['вс', 0], ['воскресенье', 0], ['воскр', 0], ['sun', 0], ['sunday', 0],
]);

const RECURRENCE_LABELS = {
  daily: 'Ежедневно',
  weekdays: 'По будням',
  weekly: 'Еженедельно',
  monthly: 'Ежемесячно',
};

const PRIORITY_LABELS = {
  1: 'P1 Срочно',
  2: 'P2 Высокий',
  3: 'P3 Средний',
  4: 'P4 Низкий',
};

function nextWeekdayIso(baseDate, targetDow) {
  const currentDow = baseDate.getDay();
  let diff = (targetDow - currentDow + 7) % 7;
  if (diff === 0) diff = 7;
  return toLocalIsoDate(new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + diff));
}

function normalizeDdMmDate(dayStr, monthStr, yearStr, now) {
  const day = Number(dayStr);
  const month = Number(monthStr);
  let year = yearStr ? Number(yearStr) : now.getFullYear();
  if (year < 100) year += 2000;
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
    return null;
  }
  if (!yearStr) {
    const todayIso = toLocalIsoDate(now);
    const probeIso = toLocalIsoDate(probe);
    if (probeIso < todayIso) {
      const nextYearProbe = new Date(year + 1, month - 1, day);
      if (nextYearProbe.getMonth() === month - 1 && nextYearProbe.getDate() === day) {
        return toLocalIsoDate(nextYearProbe);
      }
    }
  }
  return toLocalIsoDate(probe);
}

/**
 * Parses quick-capture task/idea input in Russian or English.
 * Supports:
 * - Due dates: сегодня/today, завтра/tomorrow, послезавтра/dayafter, weekdays (пн..вс/mon..sun),
 *   YYYY-MM-DD, DD.MM(.YYYY), +Nd, через N дн/дня/дней
 * - Due time: в HH:MM, @HH:MM, or standalone HH:MM
 * - Priority: !1..4, !p1..p4, !срочно/!urgent, !высокий/!high, !средний/!med, !низкий/!low
 * - Important: *, ★, !важно, !star
 * - My Day: @мойдень, @myday, @день
 * - Recurrence: ежедневно/каждый день/daily, по будням/weekdays, еженедельно/каждую неделю/weekly,
 *   ежемесячно/каждый месяц/monthly
 * - Estimate: ~25m / ~25м / ~1h / ~1ч / ~1.5ч
 * - Tags: #tag
 */
export function parseTodoQuickInput(rawInput, now = new Date()) {
  const original = String(rawInput || '').trim();
  if (!original) {
    return {
      title: '',
      dueDate: null,
      dueTime: null,
      priority: null,
      important: false,
      inMyDay: false,
      tags: [],
      recurrence: 'none',
      estimatedMinutes: 0,
      tokens: [],
    };
  }

  const baseDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const todayIso = toLocalIsoDate(baseDate);

  let text = original;
  let dueDate = null;
  let dueTime = null;
  let priority = null;
  let important = false;
  let inMyDay = false;
  let recurrence = 'none';
  let estimatedMinutes = 0;
  const tags = [];
  const seenTags = new Set();
  const tokens = [];

  const stripMatch = (regex, onMatch) => {
    text = text.replace(regex, (...args) => {
      const consumed = onMatch(...args);
      return consumed ? ' ' : args[0];
    });
  };

  // Multi-word recurrence phrases first
  stripMatch(/(^|\s)(каждый\s+день|ежедневно|daily)(?=\s|$)/giu, (full, pre, word) => {
    if (recurrence === 'none') {
      recurrence = 'daily';
      tokens.push({ raw: word, kind: 'recurrence', label: `🔁 ${RECURRENCE_LABELS.daily}` });
    }
    return true;
  });

  stripMatch(/(^|\s)(по\s+будням|будни|weekdays)(?=\s|$)/giu, (full, pre, word) => {
    if (recurrence === 'none') {
      recurrence = 'weekdays';
      tokens.push({ raw: word, kind: 'recurrence', label: `🔁 ${RECURRENCE_LABELS.weekdays}` });
    }
    return true;
  });

  stripMatch(/(^|\s)(каждую\s+неделю|еженедельно|weekly)(?=\s|$)/giu, (full, pre, word) => {
    if (recurrence === 'none') {
      recurrence = 'weekly';
      tokens.push({ raw: word, kind: 'recurrence', label: `🔁 ${RECURRENCE_LABELS.weekly}` });
    }
    return true;
  });

  stripMatch(/(^|\s)(каждый\s+месяц|ежемесячно|monthly)(?=\s|$)/giu, (full, pre, word) => {
    if (recurrence === 'none') {
      recurrence = 'monthly';
      tokens.push({ raw: word, kind: 'recurrence', label: `🔁 ${RECURRENCE_LABELS.monthly}` });
    }
    return true;
  });

  // Relative offset phrases: "через N дн/дня/дней" or "+Nd"
  stripMatch(/(^|\s)через\s+(\d{1,3})\s*(?:д|дн|дня|дней)(?=\s|$)/giu, (full, pre, numStr) => {
    const n = Number(numStr);
    if (!dueDate && Number.isInteger(n) && n >= 0 && n <= 365) {
      dueDate = addDaysToIsoDate(todayIso, n);
      tokens.push({ raw: full.trim(), kind: 'due', label: `📅 +${n}д` });
    }
    return true;
  });

  stripMatch(/(^|\s)\+(\d{1,3})[dд](?=\s|$)/giu, (full, pre, numStr) => {
    const n = Number(numStr);
    if (!dueDate && Number.isInteger(n) && n >= 0 && n <= 365) {
      dueDate = addDaysToIsoDate(todayIso, n);
      tokens.push({ raw: `+${numStr}`, kind: 'due', label: `📅 +${n}д` });
    }
    return true;
  });

  // My Day markers
  stripMatch(/(^|\s)@(мойдень|мой_день|myday|день)(?=\s|$)/giu, (full, pre, word) => {
    inMyDay = true;
    tokens.push({ raw: `@${word}`, kind: 'myday', label: '☀ Мой день' });
    return true;
  });

  // Tags (#tag)
  stripMatch(/(^|\s)#([\p{L}\p{N}_-]{1,32})/gu, (full, pre, rawTag) => {
    const clean = rawTag.toLowerCase();
    if (clean && !seenTags.has(clean) && tags.length < 10) {
      seenTags.add(clean);
      tags.push(clean);
      tokens.push({ raw: `#${rawTag}`, kind: 'tag', label: `#${clean}` });
    }
    return true;
  });

  // Important markers: * / ★ / !важно / !star
  stripMatch(/(^|\s)(?:!(важно|star|important)|([*★]))(?=\s|$)/giu, (full) => {
    important = true;
    tokens.push({ raw: full.trim(), kind: 'important', label: '★ Важно' });
    return true;
  });

  // Priority markers: !1..4, !p1..p4, !срочно, !высокий, !средний, !низкий
  stripMatch(/(^|\s)!(p?[1-4]|срочно|urgent|высокий|high|средний|medium|med|низкий|low)(?=\s|$)/giu, (full, pre, val) => {
    const norm = val.toLowerCase();
    let p = null;
    if (norm === '1' || norm === 'p1' || norm === 'срочно' || norm === 'urgent') p = 1;
    else if (norm === '2' || norm === 'p2' || norm === 'высокий' || norm === 'high') p = 2;
    else if (norm === '3' || norm === 'p3' || norm === 'средний' || norm === 'medium' || norm === 'med') p = 3;
    else if (norm === '4' || norm === 'p4' || norm === 'низкий' || norm === 'low') p = 4;
    if (p !== null && priority === null) {
      priority = p;
      tokens.push({ raw: `!${val}`, kind: 'priority', label: PRIORITY_LABELS[p] });
      return true;
    }
    return false;
  });

  // Estimate: ~25m / ~25м / ~1h / ~1ч / ~1.5h
  stripMatch(/(^|\s)~(\d{1,3}(?:[.,]\d)?)\s*(h|ч|m|м|min|мин)?(?=\s|$)/giu, (full, pre, numStr, unitRaw) => {
    const val = Number(numStr.replace(',', '.'));
    if (!Number.isFinite(val) || val <= 0) return false;
    const unit = (unitRaw || 'm').toLowerCase();
    const mins = (unit === 'h' || unit === 'ч') ? Math.round(val * 60) : Math.round(val);
    const clamped = Math.max(1, Math.min(1440, mins));
    if (estimatedMinutes === 0) {
      estimatedMinutes = clamped;
      tokens.push({ raw: full.trim(), kind: 'estimate', label: `⏱ ${clamped}м` });
    }
    return true;
  });

  // Time: "в HH:MM", "@HH:MM", or standalone "HH:MM"
  stripMatch(/(^|\s)(?:в\s+|@)?([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/giu, (full, pre, hh, mm) => {
    const formatted = `${hh.padStart(2, '0')}:${mm}`;
    if (!dueTime) {
      dueTime = formatted;
      tokens.push({ raw: full.trim(), kind: 'time', label: `⏰ ${formatted}` });
    }
    return true;
  });

  // Explicit ISO date: YYYY-MM-DD
  stripMatch(/(^|\s)(\d{4}-\d{2}-\d{2})(?=\s|$)/g, (full, pre, iso) => {
    if (!dueDate && parseIsoDateParts(iso)) {
      dueDate = iso;
      tokens.push({ raw: iso, kind: 'due', label: `📅 ${iso}` });
      return true;
    }
    return false;
  });

  // Explicit DD.MM or DD.MM.YYYY
  stripMatch(/(^|\s)(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?=\s|$)/g, (full, pre, d, m, y) => {
    if (dueDate) return false;
    const iso = normalizeDdMmDate(d, m, y, baseDate);
    if (!iso) return false;
    dueDate = iso;
    tokens.push({ raw: full.trim(), kind: 'due', label: `📅 ${iso}` });
    return true;
  });

  // Natural keywords: сегодня / завтра / послезавтра / today / tomorrow / dayafter
  stripMatch(/(^|\s)(сегодня|today|завтра|tomorrow|послезавтра|dayafter)(?=\s|$)/giu, (full, pre, word) => {
    if (dueDate) return false;
    const norm = word.toLowerCase();
    if (norm === 'сегодня' || norm === 'today') {
      dueDate = todayIso;
      tokens.push({ raw: word, kind: 'due', label: '📅 Сегодня' });
    } else if (norm === 'завтра' || norm === 'tomorrow') {
      dueDate = addDaysToIsoDate(todayIso, 1);
      tokens.push({ raw: word, kind: 'due', label: '📅 Завтра' });
    } else {
      dueDate = addDaysToIsoDate(todayIso, 2);
      tokens.push({ raw: word, kind: 'due', label: '📅 Послезавтра' });
    }
    return true;
  });

  // Weekdays (with optional "в "/"на "/"on ")
  stripMatch(/(^|\s)(?:(?:в|на|on)\s+)?([\p{L}]{2,12})(?=\s|$)/giu, (full, pre, word) => {
    if (dueDate) return false;
    const dow = WEEKDAY_MAP.get(word.toLowerCase());
    if (dow === undefined) return false;
    dueDate = nextWeekdayIso(baseDate, dow);
    tokens.push({ raw: full.trim(), kind: 'due', label: `📅 ${dueDate}` });
    return true;
  });

  const cleanTitle = text.replace(/\s+/g, ' ').trim() || original;

  return {
    title: cleanTitle,
    dueDate,
    dueTime,
    priority,
    important,
    inMyDay,
    tags,
    recurrence,
    estimatedMinutes,
    tokens,
  };
}

export function formatDueLabel(dueDate, now = new Date()) {
  if (!dueDate) return { label: '', kind: 'none' };
  const parts = parseIsoDateParts(dueDate);
  if (!parts) return { label: String(dueDate), kind: 'upcoming' };
  const todayIso = toLocalIsoDate(now);
  const tomorrowIso = addDaysToIsoDate(todayIso, 1);
  if (dueDate < todayIso) {
    return { label: `Просрочено (${dueDate})`, kind: 'overdue' };
  }
  if (dueDate === todayIso) {
    return { label: 'Сегодня', kind: 'today' };
  }
  if (dueDate === tomorrowIso) {
    return { label: 'Завтра', kind: 'tomorrow' };
  }
  return { label: dueDate, kind: 'upcoming' };
}

export function computeNextRecurrenceDate(currentDueDate, recurrence, now = new Date()) {
  if (!recurrence || recurrence === 'none') return null;
  const anchorIso = parseIsoDateParts(currentDueDate) ? currentDueDate : toLocalIsoDate(now);
  const anchor = parseIsoDateParts(anchorIso);
  if (!anchor) return null;

  if (recurrence === 'daily') {
    return addDaysToIsoDate(anchorIso, 1);
  }
  if (recurrence === 'weekdays') {
    let next = new Date(anchor.year, anchor.month - 1, anchor.day + 1);
    while (next.getDay() === 0 || next.getDay() === 6) {
      next = new Date(next.getFullYear(), next.getMonth(), next.getDate() + 1);
    }
    return toLocalIsoDate(next);
  }
  if (recurrence === 'weekly') {
    return addDaysToIsoDate(anchorIso, 7);
  }
  if (recurrence === 'monthly') {
    const targetMonthZeroBased = anchor.month; // +1 month -> 0-based equals current 1-based month
    const targetYear = anchor.year + Math.floor(targetMonthZeroBased / 12);
    const normMonth = targetMonthZeroBased % 12;
    const daysInTargetMonth = new Date(targetYear, normMonth + 1, 0).getDate();
    const clampedDay = Math.min(anchor.day, daysInTargetMonth);
    return toLocalIsoDate(new Date(targetYear, normMonth, clampedDay));
  }
  return null;
}
