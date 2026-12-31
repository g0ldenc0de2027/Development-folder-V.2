import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hardenNtfsDaclSync } from './win-safe-io.mjs';
import { discoverAntigravityCatalog } from './adapters/primary-providers.mjs';
import { readCodexLocalQuotaSnapshot } from './usage-receipts.mjs';

export const DEFAULT_TOKEN_WATCH_CONFIG = Object.freeze({
  windowMinutes: 30,
  pollIntervalSec: 15,
  warnBurn2h30Pct: 35,
  critBurn2h30Pct: 45,
  warnContextK: 180,
  critContextK: 250,
  warnNeonPct: 30,
  critNeonPct: 45,
  alertOnXHigh: true,
  warnCacheHitPct: 90,
  critCacheHitPct: 85,
  critColdMisses: 3,
  leakDiffThreshold: 5,
  quotaPctPerRawM: 4.95,
});

const LS_TAIL_MAX_BYTES = 512 * 1024;
const TRANSCRIPT_INITIAL_MAX_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_CHUNK_MAX_BYTES = 2 * 1024 * 1024;
const LIVE_QUOTA_CACHE_TTL_MS = 20_000;
const transcriptCache = new Map();
let liveQuotaCache = { fetchedAtMs: 0, snapshot: null };

function clampNum(v, min, max, fallback, digits = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  if (digits <= 0) return Math.round(clamped);
  const f = 10 ** digits;
  return Math.round(clamped * f) / f;
}

export function normalizeTokenWatchConfig(raw = {}) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const windowMinutes = clampNum(r.windowMinutes, 5, 180, DEFAULT_TOKEN_WATCH_CONFIG.windowMinutes);
  const pollIntervalSec = clampNum(r.pollIntervalSec, 5, 120, DEFAULT_TOKEN_WATCH_CONFIG.pollIntervalSec);
  const warnBurn2h30Pct = clampNum(r.warnBurn2h30Pct, 10, 150, DEFAULT_TOKEN_WATCH_CONFIG.warnBurn2h30Pct);
  const critBurn2h30Pct = Math.max(
    warnBurn2h30Pct,
    clampNum(r.critBurn2h30Pct, 15, 200, DEFAULT_TOKEN_WATCH_CONFIG.critBurn2h30Pct),
  );
  const warnContextK = clampNum(r.warnContextK, 50, 900, DEFAULT_TOKEN_WATCH_CONFIG.warnContextK);
  const critContextK = Math.max(
    warnContextK,
    clampNum(r.critContextK, 60, 1000, DEFAULT_TOKEN_WATCH_CONFIG.critContextK),
  );
  const warnNeonPct = clampNum(r.warnNeonPct, 5, 95, DEFAULT_TOKEN_WATCH_CONFIG.warnNeonPct);
  const critNeonPct = Math.max(
    warnNeonPct,
    clampNum(r.critNeonPct, 10, 100, DEFAULT_TOKEN_WATCH_CONFIG.critNeonPct),
  );
  const warnCacheHitPct = clampNum(r.warnCacheHitPct, 50, 99, DEFAULT_TOKEN_WATCH_CONFIG.warnCacheHitPct);
  const critCacheHitPct = Math.min(
    warnCacheHitPct,
    clampNum(r.critCacheHitPct, 30, 98, DEFAULT_TOKEN_WATCH_CONFIG.critCacheHitPct),
  );
  const critColdMisses = clampNum(r.critColdMisses, 1, 30, DEFAULT_TOKEN_WATCH_CONFIG.critColdMisses);
  const leakDiffThreshold = clampNum(r.leakDiffThreshold, 2, 50, DEFAULT_TOKEN_WATCH_CONFIG.leakDiffThreshold);
  const quotaPctPerRawM = clampNum(r.quotaPctPerRawM, 1, 20, DEFAULT_TOKEN_WATCH_CONFIG.quotaPctPerRawM, 2);
  const alertOnXHigh = typeof r.alertOnXHigh === 'boolean' ? r.alertOnXHigh : DEFAULT_TOKEN_WATCH_CONFIG.alertOnXHigh;

  return {
    windowMinutes,
    pollIntervalSec,
    warnBurn2h30Pct,
    critBurn2h30Pct,
    warnContextK,
    critContextK,
    warnNeonPct,
    critNeonPct,
    alertOnXHigh,
    warnCacheHitPct,
    critCacheHitPct,
    critColdMisses,
    leakDiffThreshold,
    quotaPctPerRawM,
  };
}

export function resolveTokenWatchConfigPath({ dataDir = '', explicitPath = '' } = {}) {
  const clean = String(explicitPath || '').trim();
  if (clean) return path.resolve(clean);
  const base = String(dataDir || '').trim()
    || path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'df-control-center');
  return path.join(path.resolve(base), 'token-watch-config.json');
}

function lstatSafe(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function assertSafeConfigTarget(filePath, trustedBaseDir = '') {
  const resolved = path.resolve(filePath);
  const rootLimit = trustedBaseDir ? path.resolve(trustedBaseDir) : path.parse(resolved).root;
  const dir = path.dirname(resolved);

  // Walk every existing ancestor down to the trusted base (or filesystem root) rejecting symlinks/junctions.
  let cur = dir;
  const visited = new Set();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const st = lstatSafe(cur);
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error('TOKEN_WATCH_CONFIG_UNSAFE_DIR');
      }
    }
    if (cur.toLowerCase() === rootLimit.toLowerCase()) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const fileStat = lstatSafe(resolved);
  if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) {
    throw new Error('TOKEN_WATCH_CONFIG_UNSAFE_FILE');
  }
  return resolved;
}

export function readTokenWatchConfig(opts = {}) {
  const target = resolveTokenWatchConfigPath(opts);
  try {
    assertSafeConfigTarget(target, opts.dataDir || '');
    const stat = lstatSafe(target);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
      return { source: 'default', path: target, config: { ...DEFAULT_TOKEN_WATCH_CONFIG } };
    }
    const raw = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { source: 'default', path: target, config: { ...DEFAULT_TOKEN_WATCH_CONFIG } };
    }
    return {
      source: 'file',
      path: target,
      config: normalizeTokenWatchConfig(parsed),
    };
  } catch {
    return { source: 'default', path: target, config: { ...DEFAULT_TOKEN_WATCH_CONFIG } };
  }
}

export function writeTokenWatchConfig(patch = {}, opts = {}) {
  const target = assertSafeConfigTarget(resolveTokenWatchConfigPath(opts), opts.dataDir || '');
  const current = readTokenWatchConfig(opts).config;
  const merged = normalizeTokenWatchConfig({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  assertSafeConfigTarget(target, opts.dataDir || '');

  const nonce = crypto.randomBytes(6).toString('hex');
  const tmp = `${target}.${process.pid}.${nonce}.tmp`;
  const payload = `${JSON.stringify(merged, null, 2)}\n`;
  let createdTmp = false;
  try {
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    createdTmp = true;
    hardenNtfsDaclSync(tmp);
    fs.renameSync(tmp, target);
    createdTmp = false;
  } finally {
    if (createdTmp) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup errors on already-moved temp file.
      }
    }
  }
  return { source: 'file', path: target, config: merged };
}

export function resetTokenWatchConfig(opts = {}) {
  return writeTokenWatchConfig({ ...DEFAULT_TOKEN_WATCH_CONFIG }, opts);
}

export function formatModelDisplayName(rawModel = '') {
  const s = String(rawModel || '').trim();
  if (!s || s === 'unknown') return 'Неизвестная модель';
  if (s === 'checkpoint') return 'Компактизация';
  const low = s.toLowerCase();
  const tier = low.includes('xhigh')
    ? 'XHigh'
    : low.includes('high')
      ? 'High'
      : low.includes('medium')
        ? 'Medium'
        : low.includes('low')
          ? 'Low'
          : '';
  if (low.includes('neon')) return tier ? `Gemini Neon (${tier})` : 'Gemini Neon';
  if (low.includes('helium')) return tier ? `Gemini Helium (${tier})` : 'Gemini Helium';
  if (low.includes('hydrogen')) return tier ? `Gemini Hydrogen (${tier})` : 'Gemini Hydrogen';
  if (low.includes('carbon')) return tier ? `Gemini Carbon (${tier})` : 'Gemini Carbon';
  if (low.includes('opus')) return tier ? `Claude Opus (${tier})` : 'Claude Opus';
  if (low.includes('sonnet')) return tier ? `Claude Sonnet (${tier})` : 'Claude Sonnet';
  return s.slice(0, 48);
}

export function classifyModelFamily(rawModel = '') {
  const low = String(rawModel || '').toLowerCase();
  const isXHigh = low.includes('xhigh');
  if (low.includes('neon')) return { family: 'neon', isXHigh };
  if (low.includes('helium')) return { family: 'helium', isXHigh };
  if (low.includes('hydrogen')) return { family: 'hydrogen', isXHigh };
  if (low.includes('carbon')) return { family: 'carbon', isXHigh };
  return { family: 'other', isXHigh };
}

function defaultBrainDir() {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
}

function defaultLsLogPath() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'logs', 'language_server.log');
  }
  return path.join(os.homedir(), '.config', 'Antigravity', 'logs', 'language_server.log');
}

function parseEventLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const tsMs = Date.parse(obj.created_at || '');
  if (!Number.isFinite(tsMs)) return null;
  const type = String(obj.type || '');
  if (type === 'USER_INPUT') {
    return { kind: 'user', tsMs };
  }
  const hasUsage = obj.input_tokens !== undefined || obj.output_tokens !== undefined;
  if (!hasUsage) return null;
  const inputTokens = Math.max(0, Number(obj.input_tokens) || 0);
  const cacheReadTokens = Math.max(0, Number(obj.cache_read_tokens) || 0);
  const outputTokens = Math.max(0, Number(obj.output_tokens) || 0);
  const stepIndex = Number.isFinite(Number(obj.step_index)) ? Number(obj.step_index) : -1;
  const model = String(obj.model || (type === 'CHECKPOINT' ? 'checkpoint' : 'unknown'));
  return {
    kind: 'llm',
    tsMs,
    type,
    model,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    stepIndex,
  };
}

async function readFileSliceAsync(filePath, offset, length) {
  if (length <= 0) return '';
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

async function parseTranscriptEventsIncremental(filePath, stat, minKeepTsMs) {
  const dev = Number(stat.dev) || 0;
  const ino = Number(stat.ino) || 0;
  const size = Number(stat.size) || 0;
  const mtimeMs = Number(stat.mtimeMs) || 0;
  const ctimeMs = Number(stat.ctimeMs) || 0;

  const cached = transcriptCache.get(filePath);
  const sameIdentity = cached && cached.dev === dev && cached.ino === ino;

  if (sameIdentity && cached.size === size && cached.mtimeMs === mtimeMs && cached.ctimeMs === ctimeMs) {
    return cached.events;
  }

  let events = [];
  let remainder = '';
  let readOffset = 0;
  let dropFirstLine = false;

  if (sameIdentity && size > cached.offset && size - cached.offset <= TRANSCRIPT_CHUNK_MAX_BYTES) {
    events = cached.events.filter((e) => e.tsMs >= minKeepTsMs);
    remainder = cached.remainder;
    readOffset = cached.offset;
  } else {
    readOffset = Math.max(0, size - TRANSCRIPT_INITIAL_MAX_BYTES);
    dropFirstLine = readOffset > 0;
  }

  const readLen = Math.min(size - readOffset, TRANSCRIPT_CHUNK_MAX_BYTES);
  const chunk = await readFileSliceAsync(filePath, readOffset, readLen);
  const combined = remainder + chunk;
  const lines = combined.split(/\r?\n/);
  if (dropFirstLine && lines.length > 0) lines.shift();

  let nextRemainder = '';
  if (!combined.endsWith('\n') && lines.length > 0) {
    const tail = lines.pop();
    // If the tail is already valid complete JSON, parse it now; otherwise buffer until completed.
    const maybeEv = parseEventLine(tail);
    if (maybeEv) {
      events.push(maybeEv);
    } else {
      nextRemainder = tail;
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const ev = parseEventLine(lines[i]);
    if (ev) events.push(ev);
  }

  if (events.length > 4000) {
    events = events.filter((e) => e.tsMs >= minKeepTsMs);
  }

  if (transcriptCache.size > 64) {
    const oldestKey = transcriptCache.keys().next().value;
    if (oldestKey) transcriptCache.delete(oldestKey);
  }

  transcriptCache.set(filePath, {
    dev,
    ino,
    size,
    mtimeMs,
    ctimeMs,
    offset: readOffset + readLen,
    remainder: nextRemainder,
    events,
  });
  return events;
}

function parseGlogLocalMs(mmdd, hh, mm, ss, fracStr, refNowMs) {
  const month = Number(mmdd.slice(0, 2));
  const day = Number(mmdd.slice(2, 4));
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;

  const ref = new Date(refNowMs);
  let year = ref.getFullYear();
  if (month === 12 && ref.getMonth() === 0) year -= 1;
  else if (month === 1 && ref.getMonth() === 11) year += 1;

  const ms = Number(String(fracStr || '0').padEnd(3, '0').slice(0, 3)) || 0;
  const d = new Date(year, month - 1, day, hour, minute, second, ms);
  if (
    d.getFullYear() !== year
    || d.getMonth() !== month - 1
    || d.getDate() !== day
    || d.getHours() !== hour
    || d.getMinutes() !== minute
    || d.getSeconds() !== second
  ) {
    return null;
  }
  const time = d.getTime();
  return Number.isFinite(time) ? time : null;
}

export async function readLanguageServerTailStats({
  lsLogPath = defaultLsLogPath(),
  windowStartMs,
  nowMs,
} = {}) {
  try {
    const st = await fsp.stat(lsLogPath);
    if (!st.isFile() || st.size <= 0) {
      return { available: false, coversWindow: false, lsStreamCalls: 0, overlapStartMs: windowStartMs };
    }
    const readLen = Math.min(st.size, LS_TAIL_MAX_BYTES);
    const offset = Math.max(0, st.size - readLen);
    const text = await readFileSliceAsync(lsLogPath, offset, readLen);
    const lines = text.split(/\r?\n/);
    if (offset > 0 && lines.length > 0) lines.shift();

    let firstTsMs = null;
    let lsStreamCalls = 0;
    const glogRe = /[IWEF](\d{4})\s+(\d{2}):(\d{2}):(\d{2})\.(\d+)/;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const m = glogRe.exec(line);
      if (!m) continue;
      const tsMs = parseGlogLocalMs(m[1], m[2], m[3], m[4], m[5], nowMs);
      if (tsMs === null) continue;
      if (firstTsMs === null || tsMs < firstTsMs) firstTsMs = tsMs;
      if (tsMs >= windowStartMs && tsMs <= nowMs && line.includes('streamGenerateContent')) {
        lsStreamCalls += 1;
      }
    }
    const overlapStartMs = firstTsMs !== null ? Math.max(windowStartMs, firstTsMs) : windowStartMs;
    const coversWindow = firstTsMs !== null && firstTsMs <= windowStartMs + 60_000;
    const hasReliableOverlap = firstTsMs !== null && (coversWindow || (nowMs - overlapStartMs >= 60_000));
    return {
      available: firstTsMs !== null,
      coversWindow,
      hasReliableOverlap,
      lsStreamCalls,
      overlapStartMs,
      logStartUtc: firstTsMs !== null ? new Date(firstTsMs).toISOString() : null,
    };
  } catch {
    return { available: false, coversWindow: false, hasReliableOverlap: false, lsStreamCalls: 0, overlapStartMs: windowStartMs };
  }
}

function isLoopbackAddress(address) {
  const m = /^(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/i.exec(String(address || '').trim());
  if (!m) return false;
  const port = Number(m[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isValidFraction(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

function extractQuotaFromSnapshot(snap, nowMs, source) {
  if (!snap || typeof snap !== 'object') return null;
  const models = Array.isArray(snap.models) ? snap.models : [];
  const geminiModels = models.filter((m) => {
    const id = String(m?.id || m?.label || '').toLowerCase();
    return (id.includes('gemini') || id.includes('orchestrator')) && isValidFraction(m?.quotaInfo?.remainingFraction);
  });
  const picked = geminiModels[0] || models.find((m) => isValidFraction(m?.quotaInfo?.remainingFraction)) || null;
  if (!picked) return null;
  const remainingPct = Math.round(picked.quotaInfo.remainingFraction * 1000) / 10;
  const capturedMs = Date.parse(snap.capturedAtUtc || '');
  const staleSec = Number.isFinite(capturedMs) ? Math.max(0, Math.round((nowMs - capturedMs) / 1000)) : null;
  return {
    available: true,
    source,
    remainingPct,
    usedPct: Math.round((100 - remainingPct) * 10) / 10,
    resetTime: picked.quotaInfo.resetTime ? String(picked.quotaInfo.resetTime) : null,
    planName: snap.planStatus?.planName ? String(snap.planStatus.planName) : null,
    capturedAtUtc: snap.capturedAtUtc ? String(snap.capturedAtUtc) : null,
    staleSec,
  };
}

async function readAntigravityQuota({
  quotaSnapshotPaths = [],
  nowMs = Date.now(),
  allowLiveLs = true,
  codexHomeDir = '',
} = {}) {
  if (allowLiveLs && isLoopbackAddress(process.env.ANTIGRAVITY_LS_ADDRESS) && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    if (liveQuotaCache.snapshot && nowMs - liveQuotaCache.fetchedAtMs < LIVE_QUOTA_CACHE_TTL_MS) {
      const cachedExtracted = extractQuotaFromSnapshot(liveQuotaCache.snapshot, nowMs, 'antigravity_ls_live');
      if (cachedExtracted) return cachedExtracted;
    }
    try {
      const live = await discoverAntigravityCatalog({
        lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
        csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
        timeoutMs: 1500,
      });
      if (live?.source === 'antigravity_ls_live' && Array.isArray(live.models) && live.models.length > 0) {
        const wrapped = {
          capturedAtUtc: new Date(nowMs).toISOString(),
          planStatus: live.planStatus || null,
          models: live.models,
        };
        const extracted = extractQuotaFromSnapshot(wrapped, nowMs, 'antigravity_ls_live');
        if (extracted) {
          liveQuotaCache = { fetchedAtMs: nowMs, snapshot: wrapped };
          return extracted;
        }
      }
    } catch {
      // Fall through to persisted runtime-antigravity-models.json snapshot.
    }
  }

  let best = null;
  let bestCapturedMs = -1;
  for (const candidate of quotaSnapshotPaths) {
    if (!candidate) continue;
    try {
      const raw = await fsp.readFile(candidate, 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      const capMs = Date.parse(parsed?.capturedAtUtc || '');
      const rank = Number.isFinite(capMs) ? capMs : 0;
      if (rank >= bestCapturedMs) {
        const extracted = extractQuotaFromSnapshot(parsed, nowMs, 'snapshot_file');
        if (extracted) {
          best = extracted;
          bestCapturedMs = rank;
        }
      }
    } catch {
      // Ignore unreadable snapshot candidate.
    }
  }
  return best || {
    available: false,
    source: 'unavailable',
    remainingPct: null,
    usedPct: null,
    resetTime: null,
    planName: null,
    capturedAtUtc: null,
    staleSec: null,
  };
}

export function evaluateTokenWatchTrafficLight(metrics, config = DEFAULT_TOKEN_WATCH_CONFIG) {
  const cfg = normalizeTokenWatchConfig(config);
  const alerts = [];

  if (metrics.leak?.leakDetected) {
    alerts.push({
      severity: 'critical',
      code: 'HIDDEN_API_LEAK',
      title: `Обнаружено расхождение LS vs транскрипт (+${metrics.leak.diff} вызовов)`,
      detail: `Language Server отправил ${metrics.leak.lsStreamCalls} streamGenerateContent против ${metrics.leak.transcriptCallsInOverlap} шагов в логе.`,
      actionHint: 'Проверь зависшие ретраи, сторонние хуки или перезапусти Antigravity.',
    });
  }

  if (cfg.alertOnXHigh && metrics.models.xhighRecent) {
    alerts.push({
      severity: 'critical',
      code: 'XHIGH_ACTIVE',
      title: 'Включён режим XHigh (максимальный расход)',
      detail: `За последние минуты зафиксировано ${metrics.models.xhighCalls} вызовов в XHigh — 100% шагов идут без делегирования в Helium.`,
      actionHint: 'Переключи селектор модели на Orchestrator (Neon) или Gemini Helium (High).',
    });
  }

  if (metrics.calls >= 3 && (metrics.cache.hitPct < cfg.critCacheHitPct || metrics.cache.coldMisses >= cfg.critColdMisses)) {
    alerts.push({
      severity: 'critical',
      code: 'KV_CACHE_CRITICAL',
      title: `Сбой KV-кэша: Hit ${metrics.cache.hitPct}% (холодных промахов: ${metrics.cache.coldMisses})`,
      detail: 'Кэш префикса сбрасывается чаще нормы — входной контекст оплачивается по полной цене.',
      actionHint: 'Проверь hooks.json, перезапуски MCP и не меняй системные файлы в ходе чата.',
    });
  } else if (metrics.calls >= 3 && metrics.cache.hitPct < cfg.warnCacheHitPct) {
    alerts.push({
      severity: 'warn',
      code: 'KV_CACHE_WARN',
      title: `Снижен KV-Cache Hit: ${metrics.cache.hitPct}% (норма >= ${cfg.warnCacheHitPct}%)`,
      detail: `Холодных промахов за окно: ${metrics.cache.coldMisses}.`,
      actionHint: 'Избегай лишних переключений моделей и перезапусков MCP посреди активной сессии.',
    });
  }

  if (metrics.activeChat && metrics.activeChat.contextK >= cfg.critContextK) {
    alerts.push({
      severity: 'critical',
      code: 'CONTEXT_OVERHEAT_CRIT',
      title: `Контекст активного чата ${metrics.activeChat.contextK}K (>= ${cfg.critContextK}K)`,
      detail: `Чат ${metrics.activeChat.shortId}: каждый шаг тянет огромный префикс (порог >200K усиливает расход).`,
      actionHint: 'Открой новый чистый чат или выполни /compact.',
    });
  } else if (metrics.activeChat && metrics.activeChat.contextK >= cfg.warnContextK) {
    alerts.push({
      severity: 'warn',
      code: 'CONTEXT_OVERHEAT_WARN',
      title: `Контекст активного чата ${metrics.activeChat.contextK}K (>= ${cfg.warnContextK}K)`,
      detail: `Чат ${metrics.activeChat.shortId} приближается к стоп-порогу.`,
      actionHint: 'После текущей волны открой новый чат или выполни /compact.',
    });
  }

  if (metrics.burn.estBurn2h30Pct >= cfg.critBurn2h30Pct) {
    alerts.push({
      severity: 'critical',
      code: 'BURN_RATE_CRIT',
      title: `Высокий темп квоты: ~${metrics.burn.estBurn2h30Pct}% за 2.5ч (порог ${cfg.critBurn2h30Pct}%)`,
      detail: `За окно ${cfg.windowMinutes}м: ~${metrics.burn.estBurnWindowPct}% (${metrics.calls} выз., ${metrics.burn.weightedRawM}M взвеш. ток.).`,
      actionHint: 'Снизь число отдельных коротких сообщений, объединяй команды пачкой или переключись на Helium.',
    });
  } else if (metrics.burn.estBurn2h30Pct >= cfg.warnBurn2h30Pct) {
    alerts.push({
      severity: 'warn',
      code: 'BURN_RATE_WARN',
      title: `Повышенный темп квоты: ~${metrics.burn.estBurn2h30Pct}% за 2.5ч (норма <= ${cfg.warnBurn2h30Pct}%)`,
      detail: `Темп ~${metrics.burn.estBurn30mPct}% за 30 мин при ${metrics.density.callsPerHour} выз./ч.`,
      actionHint: 'Группируй однотипные задачи в 1 сообщение, избегай пустых промежуточных шагов.',
    });
  }

  if (metrics.calls >= 6 && metrics.models.neonPct >= cfg.critNeonPct) {
    alerts.push({
      severity: 'critical',
      code: 'NEON_SHARE_CRIT',
      title: `Перекос в дорогую Neon: ${metrics.models.neonPct}% (>= ${cfg.critNeonPct}%)`,
      detail: `${metrics.models.neonCalls} из ${metrics.calls} вызовов пошли в Neon (сообщений пользователя: ${metrics.density.userMessages}).`,
      actionHint: 'На рутинные пачки переключи селектор на Gemini Helium (High) или подавай задачи крупнее.',
    });
  } else if (metrics.calls >= 6 && metrics.models.neonPct >= cfg.warnNeonPct) {
    alerts.push({
      severity: 'warn',
      code: 'NEON_SHARE_WARN',
      title: `Повышенная доля Neon: ${metrics.models.neonPct}% (порог ${cfg.warnNeonPct}%)`,
      detail: `${metrics.models.neonCalls} Neon / ${metrics.models.heliumCalls} Helium за последние ${cfg.windowMinutes} мин.`,
      actionHint: 'Отдавай однотипные проверки списком в одном сообщении — оркестратор реже будет звать Neon.',
    });
  }

  const hasCrit = alerts.some((a) => a.severity === 'critical');
  const hasWarn = alerts.some((a) => a.severity === 'warn');

  // Always prioritize critical/warn alerts (e.g. LS leak with 0 transcript calls) over idle.
  let level = 'ok';
  if (hasCrit) level = 'critical';
  else if (hasWarn) level = 'warn';
  else if (metrics.calls === 0 && !metrics.activeChat) level = 'idle';

  let diagnosis = 'healthy';
  if (alerts.some((a) => ['HIDDEN_API_LEAK', 'KV_CACHE_CRITICAL', 'KV_CACHE_WARN', 'XHIGH_ACTIVE'].includes(a.code))) {
    diagnosis = 'technical_anomaly';
  } else if (alerts.some((a) => ['CONTEXT_OVERHEAT_CRIT', 'CONTEXT_OVERHEAT_WARN', 'NEON_SHARE_CRIT', 'NEON_SHARE_WARN'].includes(a.code))) {
    diagnosis = 'context_or_model_heavy';
  } else if (alerts.some((a) => ['BURN_RATE_CRIT', 'BURN_RATE_WARN'].includes(a.code))) {
    diagnosis = 'high_work_tempo';
  } else if (level === 'idle') {
    diagnosis = 'idle';
  }

  const headlineByLevel = {
    idle: 'Ожидание активности',
    ok: 'Расход в норме',
    warn: 'Внимание: темп растёт',
    critical: 'Перерасход токенов',
  };

  const summaryByDiagnosis = {
    idle: `За последние ${cfg.windowMinutes} мин новых LLM-вызовов не зафиксировано.`,
    healthy: `Кэш ${metrics.cache.hitPct}%, прогноз ~${metrics.burn.estBurn2h30Pct}% за 2.5ч — всё стабильно.`,
    technical_anomaly: 'Сработала техническая тревога (кэш / XHigh / расхождение LS) — требуется действие.',
    context_or_model_heavy: 'Основная причина — тяжёлый контекст или высокая доля дорогой Neon.',
    high_work_tempo: `Кэш (${metrics.cache.hitPct}%) и модель в норме — расход идёт из-за высокой плотности работы (${metrics.density.callsPerHour} выз./ч).`,
  };

  return {
    level,
    diagnosis,
    headline: headlineByLevel[level],
    summary: summaryByDiagnosis[diagnosis],
    alertCount: alerts.length,
    alerts,
  };
}

export async function collectTokenWatchSnapshot({
  brainDir = defaultBrainDir(),
  lsLogPath = defaultLsLogPath(),
  dataDir = '',
  pluginRoot = '',
  configPath = '',
  configOverride = null,
  nowMs = Date.now(),
  allowLiveLs = true,
  codexHomeDir = '',
} = {}) {
  const cfgState = configOverride
    ? { source: 'override', path: '', config: normalizeTokenWatchConfig(configOverride) }
    : readTokenWatchConfig({ dataDir, explicitPath: configPath });
  const cfg = cfgState.config;
  const windowMs = cfg.windowMinutes * 60_000;
  const windowStartMs = nowMs - windowMs;
  const recentActiveCutoffMs = nowMs - Math.max(windowMs, 120 * 60_000);
  const xhighRecentCutoffMs = nowMs - Math.min(10 * 60_000, windowMs);

  const lsStats = await readLanguageServerTailStats({ lsLogPath, windowStartMs, nowMs });

  const bucketCount = 6;
  const bucketMs = windowMs / bucketCount;
  const buckets = Array.from({ length: bucketCount }, (_, idx) => {
    const startMs = windowStartMs + idx * bucketMs;
    const d = new Date(startMs);
    const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return { index: idx, startMs, label, calls: 0, neonCalls: 0, rawM: 0, estBurnPct: 0, severity: 'ok' };
  });

  let calls = 0;
  let userMessages = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let coldMisses = 0;
  let neonCalls = 0;
  let heliumCalls = 0;
  let hydrogenCalls = 0;
  let xhighCalls = 0;
  let xhighRecent = false;
  let otherCalls = 0;
  let transcriptCallsInOverlap = 0;
  const activeMinuteSet = new Set();
  const activeConversations = new Set();
  let latestChat = null;

  try {
    const entries = await fsp.readdir(brainDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const tf = path.join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      let st;
      try {
        st = await fsp.stat(tf);
      } catch {
        continue;
      }
      if (!st.isFile() || st.mtimeMs < recentActiveCutoffMs - 60_000) continue;

      let events;
      try {
        events = await parseTranscriptEventsIncremental(tf, st, recentActiveCutoffMs);
      } catch {
        continue;
      }

      const shortId = ent.name.slice(0, 8);
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.kind === 'user') {
          if (ev.tsMs >= windowStartMs && ev.tsMs <= nowMs) {
            userMessages += 1;
          }
          continue;
        }
        if (ev.tsMs >= recentActiveCutoffMs && ev.tsMs <= nowMs) {
          const ctxTokens = ev.inputTokens + ev.cacheReadTokens;
          if (!latestChat || ev.tsMs > latestChat.tsMs) {
            latestChat = {
              conversationId: ent.name,
              shortId,
              tsMs: ev.tsMs,
              updatedAtUtc: new Date(ev.tsMs).toISOString(),
              contextTokens: ctxTokens,
              contextK: Math.round(ctxTokens / 1000),
              modelRaw: ev.model,
              modelLabel: formatModelDisplayName(ev.model),
              isXHigh: classifyModelFamily(ev.model).isXHigh,
            };
          }
        }

        if (lsStats.available && ev.tsMs >= lsStats.overlapStartMs && ev.tsMs <= nowMs) {
          transcriptCallsInOverlap += 1;
        }
        if (ev.tsMs < windowStartMs || ev.tsMs > nowMs) continue;

        calls += 1;
        inputTokens += ev.inputTokens;
        cacheReadTokens += ev.cacheReadTokens;
        outputTokens += ev.outputTokens;
        activeMinuteSet.add(Math.floor(ev.tsMs / 60_000));
        activeConversations.add(shortId);

        if (ev.cacheReadTokens === 0 && ev.inputTokens > 0 && ev.stepIndex > 1) {
          coldMisses += 1;
        }

        const cls = classifyModelFamily(ev.model);
        if (cls.family === 'neon') neonCalls += 1;
        else if (cls.family === 'helium') heliumCalls += 1;
        else if (cls.family === 'hydrogen') hydrogenCalls += 1;
        else otherCalls += 1;

        if (cls.isXHigh) {
          xhighCalls += 1;
          if (ev.tsMs >= xhighRecentCutoffMs) xhighRecent = true;
        }

        const bIdx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ev.tsMs - windowStartMs) / bucketMs)));
        const callRawM = (ev.inputTokens + 0.1 * ev.cacheReadTokens + 6 * ev.outputTokens) / 1e6;
        buckets[bIdx].calls += 1;
        if (cls.family === 'neon') buckets[bIdx].neonCalls += 1;
        buckets[bIdx].rawM += callRawM;
      }
    }
  } catch {
    // Missing brainDir yields clean empty state.
  }

  if (latestChat?.isXHigh && latestChat.tsMs >= xhighRecentCutoffMs) {
    xhighRecent = true;
  }

  const totalInput = inputTokens + cacheReadTokens;
  const cacheHitPct = totalInput > 0 ? Math.round((cacheReadTokens / totalInput) * 1000) / 10 : 100;
  const weightedRawM = Math.round(((inputTokens + 0.1 * cacheReadTokens + 6 * outputTokens) / 1e6) * 1000) / 1000;
  const estBurnWindowPct = Math.round(weightedRawM * cfg.quotaPctPerRawM * 10) / 10;
  const estBurn30mPct = Math.round(estBurnWindowPct * (30 / cfg.windowMinutes) * 10) / 10;
  const estBurn2h30Pct = Math.round(estBurnWindowPct * (150 / cfg.windowMinutes) * 10) / 10;

  const neonPct = calls > 0 ? Math.round((neonCalls / calls) * 1000) / 10 : 0;
  const heliumPct = calls > 0 ? Math.round((heliumCalls / calls) * 1000) / 10 : 0;
  const callsPerHour = Math.round((calls * (60 / cfg.windowMinutes)) * 10) / 10;
  const activeMinutes = activeMinuteSet.size;
  const activeMinutesPerHour = Math.min(60, Math.round(activeMinutes * (60 / cfg.windowMinutes)));

  const bucketWarnPct = (cfg.warnBurn2h30Pct / 150) * (cfg.windowMinutes / bucketCount);
  const bucketCritPct = (cfg.critBurn2h30Pct / 150) * (cfg.windowMinutes / bucketCount);
  for (const b of buckets) {
    b.rawM = Math.round(b.rawM * 1000) / 1000;
    b.estBurnPct = Math.round(b.rawM * cfg.quotaPctPerRawM * 100) / 100;
    b.severity = b.estBurnPct >= bucketCritPct ? 'critical' : b.estBurnPct >= bucketWarnPct ? 'warn' : 'ok';
  }

  const leakDiff = lsStats.available ? lsStats.lsStreamCalls - transcriptCallsInOverlap : 0;
  const leak = {
    available: lsStats.available,
    coversWindow: lsStats.coversWindow,
    lsStreamCalls: lsStats.lsStreamCalls,
    transcriptCallsInOverlap,
    diff: leakDiff,
    leakDetected: lsStats.available && lsStats.hasReliableOverlap && leakDiff >= cfg.leakDiffThreshold,
  };

  const quotaSnapshotPaths = [];
  if (dataDir) quotaSnapshotPaths.push(path.join(dataDir, 'runtime-antigravity-models.json'));
  if (pluginRoot) quotaSnapshotPaths.push(path.join(pluginRoot, 'runtime-antigravity-models.json'));
  if (!quotaSnapshotPaths.length) {
    quotaSnapshotPaths.push(
      path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'df-control-center', 'runtime-antigravity-models.json'),
    );
  }
  const quota = await readAntigravityQuota({ quotaSnapshotPaths, nowMs, allowLiveLs });
  const codexQuota = readCodexLocalQuotaSnapshot(codexHomeDir ? { homeDir: codexHomeDir } : {});

  const metrics = {
    windowMinutes: cfg.windowMinutes,
    calls,
    conversationsCount: activeConversations.size,
    activeChat: latestChat,
    burn: {
      weightedRawM,
      estBurnWindowPct,
      estBurn30mPct,
      estBurn2h30Pct,
      inputTokens,
      cacheReadTokens,
      outputTokens,
    },
    models: {
      neonCalls,
      heliumCalls,
      hydrogenCalls,
      xhighCalls,
      otherCalls,
      neonPct,
      heliumPct,
      xhighRecent,
    },
    cache: {
      hitPct: cacheHitPct,
      coldMisses,
    },
    density: {
      callsPerHour,
      activeMinutes,
      activeMinutesPerHour,
      userMessages,
      avgContextK: calls > 0 ? Math.round(totalInput / calls / 1000) : 0,
      avgOutputTokens: calls > 0 ? Math.round(outputTokens / calls) : 0,
    },
    leak,
    quota,
    codexQuota,
    buckets,
  };

  const status = evaluateTokenWatchTrafficLight(metrics, cfg);

  return {
    schemaVersion: 1,
    generatedAtUtc: new Date(nowMs).toISOString(),
    configSource: cfgState.source,
    config: cfg,
    status,
    metrics,
  };
}

export function buildTokenWatchSummaryLine(snapshot) {
  const s = snapshot?.status || {};
  const m = snapshot?.metrics || {};
  const level = String(s.level || 'idle').toUpperCase();
  const burn = m.burn?.estBurn2h30Pct ?? 0;
  const ctxK = m.activeChat?.contextK ?? 0;
  const hit = m.cache?.hitPct ?? 100;
  const neon = m.models?.neonPct ?? 0;
  return `Token Watch [${level}]: ~${burn}%/2.5ч | ctx ${ctxK}K | Neon ${neon}% | Cache ${hit}% | алертов: ${s.alertCount ?? 0}`;
}

export function clearTokenWatchCachesForTest() {
  transcriptCache.clear();
  liveQuotaCache = { fetchedAtMs: 0, snapshot: null };
}
