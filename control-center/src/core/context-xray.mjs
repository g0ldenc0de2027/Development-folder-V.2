import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Incremental crash-safe Context X-Ray for live Codex rollout JSONL sessions.
 * Inspired by WiseYaroslav28/crossmem (MIT). Zero external dependencies.
 */

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 24;
const TAIL_BYTES = 64;
const MAX_SCAN_DIRS = 64;
const MAX_SCAN_FILES = 256;
const DIR_CACHE_TTL_MS = 10_000;
const rolloutCache = new Map();
const dirListCache = new Map();

function safeCount(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function textWeight(val) {
  if (!val) return 0;
  const s = typeof val === 'string' ? val : JSON.stringify(val);
  return Math.max(0, Math.round(s.length / 4));
}

function tailFingerprint(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function emptyWindow(complete = false) {
  return {
    complete,
    limit: 0,
    baseTokens: 0,
    chatTokens: 0,
    toolTokens: 0,
    mediaTokens: 0,
    toolSteps: 0,
    calls: 0,
    results: 0,
    lastTotal: 0,
    lastCompactAt: null,
    compacted: false,
    hasTokenCount: false,
    awaitingUsage: false,
  };
}

export function reconcileContextBreakdown({
  baseTokens = 0,
  chatTokens = 0,
  toolTokens = 0,
  mediaTokens = 0,
  toolSteps = 0,
} = {}, totalTokens = 0, contextLimit = 0) {
  const total = safeCount(totalTokens);
  const limit = safeCount(contextLimit);
  const raw = {
    base: safeCount(baseTokens),
    chat: safeCount(chatTokens),
    tools: safeCount(toolTokens),
    media: safeCount(mediaTokens),
  };
  const sum = raw.base + raw.chat + raw.tools + raw.media;
  let categories = { base: 0, chat: 0, tools: 0, media: 0 };

  if (total > 0 && sum > 0) {
    // Largest-remainder (Hamilton) allocation across all four weights so zero-weight media never absorbs rounding error.
    const keys = ['base', 'chat', 'tools', 'media'];
    const floored = keys.map((k) => {
      const exact = (raw[k] * total) / sum;
      const n = Math.floor(exact);
      return { k, n, rem: exact - n, weight: raw[k] };
    });
    const remaining = total - floored.reduce((acc, e) => acc + e.n, 0);
    const ranked = [...floored].sort((a, b) => (b.rem - a.rem) || (b.weight - a.weight));
    for (let i = 0; i < remaining && i < ranked.length; i++) ranked[i].n += 1;
    for (const e of floored) categories[e.k] = e.n;
  } else if (total > 0) {
    categories = { base: 0, chat: total, tools: 0, media: 0 };
  }

  const fillPercent = limit > 0 ? Math.min(100, Math.round((total / limit) * 1000) / 10) : null;
  return {
    totalTokens: total,
    contextLimit: limit,
    fillPercent,
    toolSteps: safeCount(toolSteps),
    categories,
  };
}

function addItemWeight(state, item) {
  if (!item || typeof item !== 'object') return;
  const type = String(item.type || '');
  if (type === 'function_call' || type === 'custom_tool_call') {
    state.calls += 1;
    state.toolTokens += textWeight(item.arguments || item.input);
    return;
  }
  if (type === 'function_call_output' || type === 'custom_tool_call_output') {
    state.results += 1;
    state.toolTokens += textWeight(item.output);
    return;
  }
  if (type === 'message') {
    const role = String(item.role || '');
    const content = Array.isArray(item.content) ? item.content : [item.content];
    let textLen = 0;
    let mediaEst = 0;
    for (const part of content) {
      if (typeof part === 'string') textLen += part.length;
      else if (part && typeof part === 'object') {
        if (part.type === 'input_image' || part.type === 'image_url' || part.type === 'input_audio') {
          mediaEst += 1200;
        } else {
          textLen += String(part.text || part.content || '').length;
        }
      }
    }
    const w = Math.round(textLen / 4);
    if (role === 'system' || role === 'developer') state.baseTokens += w;
    else state.chatTokens += w;
    state.mediaTokens += mediaEst;
  }
}

function consumeRow(state, row) {
  if (!row || typeof row !== 'object') return;
  const p = row.payload && typeof row.payload === 'object' ? row.payload : row;
  if (row.type === 'compacted' || p.type === 'context_compacted') {
    if (p.type === 'context_compacted' && state.compacted) return;
    const savedLimit = state.limit;
    Object.assign(state, emptyWindow(true), {
      limit: savedLimit,
      compacted: true,
      awaitingUsage: true,
      lastCompactAt: typeof row.timestamp === 'string' ? row.timestamp : null,
    });
    if (Array.isArray(p.replacement_history)) {
      for (const item of p.replacement_history) addItemWeight(state, item);
    } else {
      state.baseTokens = textWeight(p.message);
    }
    return;
  }
  if (row.type === 'response_item') {
    state.compacted = false;
    addItemWeight(state, p);
    return;
  }
  if (p.type === 'token_count' && p.info) {
    state.limit = safeCount(p.info.model_context_window) || state.limit;
    const u = p.info.last_token_usage;
    if (u && typeof u === 'object') {
      const total = safeCount(u.total_tokens) || (safeCount(u.input_tokens) + safeCount(u.output_tokens));
      if (total > 0) {
        state.lastTotal = total;
        state.hasTokenCount = true;
        state.awaitingUsage = false;
      }
    }
    return;
  }
  if (row.type === 'token_usage_record' && !state.hasTokenCount && p.usage) {
    const total = safeCount(p.usage.total_tokens) || (safeCount(p.usage.input_tokens) + safeCount(p.usage.output_tokens));
    if (total > 0) {
      state.lastTotal = total;
      state.awaitingUsage = false;
    }
  }
}

function consumeLine(state, bytes, provisional = false) {
  if (!bytes.length) return;
  let row;
  try {
    row = JSON.parse(bytes.toString('utf8'));
  } catch {
    if (!provisional && bytes.toString('utf8').trim()) state.complete = false;
    return;
  }
  consumeRow(state, row);
}

export function clearContextXrayCache() {
  rolloutCache.clear();
  dirListCache.clear();
}

export function readCodexRolloutXray(filePath) {
  if (!filePath || typeof filePath !== 'string' || filePath.startsWith('sqlite:')) return null;
  let st;
  try {
    st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return null;
  } catch {
    return null;
  }

  const key = path.resolve(filePath);
  const prev = rolloutCache.get(key);
  const sameFile = Boolean(prev && prev.ino === st.ino && prev.birth === st.birthtimeMs);
  if (sameFile && st.size === prev.size && st.mtimeMs === prev.mtimeMs) {
    rolloutCache.delete(key);
    rolloutCache.set(key, prev);
    return structuredClone(prev.value);
  }

  let append = sameFile && st.size > prev.size && (st.size - prev.offset) <= MAX_READ_BYTES;
  let fd;
  let buf;
  let start;
  let nextFp;

  try {
    fd = fs.openSync(filePath, 'r');
    const overlap = append ? Math.min(prev.offset, TAIL_BYTES) : 0;
    start = append ? prev.offset : Math.max(0, st.size - MAX_READ_BYTES);
    const readLen = st.size - start + overlap;
    const raw = Buffer.allocUnsafe(readLen);
    if (fs.readSync(fd, raw, 0, readLen, start - overlap) !== readLen) return null;

    if (append) {
      const cursorEnd = prev.size - start + overlap;
      const checkStart = Math.max(0, cursorEnd - TAIL_BYTES);
      const checkSlice = raw.subarray(checkStart, cursorEnd);
      if (tailFingerprint(checkSlice) !== prev.fingerprint) {
        append = false;
        start = Math.max(0, st.size - MAX_READ_BYTES);
        const fullLen = st.size - start;
        const fullRaw = Buffer.allocUnsafe(fullLen);
        if (fs.readSync(fd, fullRaw, 0, fullLen, start) !== fullLen) return null;
        nextFp = tailFingerprint(fullRaw.subarray(Math.max(0, fullRaw.length - TAIL_BYTES)));
        buf = fullRaw;
      } else {
        nextFp = tailFingerprint(raw.subarray(Math.max(0, raw.length - TAIL_BYTES)));
        buf = raw.subarray(overlap);
      }
    } else {
      nextFp = tailFingerprint(raw.subarray(Math.max(0, raw.length - TAIL_BYTES)));
      buf = raw;
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }

  const state = append ? { ...prev.state } : emptyWindow(start === 0);
  let from = 0;
  let committedBytes = 0;
  for (let end = buf.indexOf(10); end >= 0; end = buf.indexOf(10, from)) {
    if (append || start === 0 || from > 0) consumeLine(state, buf.subarray(from, end), false);
    from = end + 1;
    committedBytes = from;
  }

  // Treat a trailing incomplete line without LF as provisional so committed offset never skips it.
  const current = { ...state };
  if (from < buf.length && (append || start === 0 || from > 0)) {
    consumeLine(current, buf.subarray(from), true);
  }

  const totalEst = current.lastTotal || (current.baseTokens + current.chatTokens + current.toolTokens + current.mediaTokens);
  const xray = reconcileContextBreakdown({
    baseTokens: current.baseTokens,
    chatTokens: current.chatTokens,
    toolTokens: current.toolTokens,
    mediaTokens: current.mediaTokens,
    toolSteps: Math.max(current.calls, current.results),
  }, totalEst, current.limit);

  const value = {
    source: 'codex_rollout',
    sessionId: path.basename(filePath, '.jsonl').slice(-36),
    updatedAtUtc: new Date(st.mtimeMs).toISOString(),
    lastCompactAt: current.lastCompactAt,
    hasExactTokens: current.hasTokenCount || current.lastTotal > 0,
    ...xray,
  };

  if (prev) {
    rolloutCache.delete(key);
  } else if (rolloutCache.size >= MAX_CACHE_ENTRIES) {
    rolloutCache.delete(rolloutCache.keys().next().value);
  }
  rolloutCache.set(key, {
    ino: st.ino,
    birth: st.birthtimeMs,
    size: st.size,
    mtimeMs: st.mtimeMs,
    offset: start + committedBytes,
    fingerprint: nextFp,
    state,
    value,
  });

  return structuredClone(value);
}

function listRecentJsonl(dirPath, maxDepth = 4, depth = 0, acc = [], budget = { dirs: 0, files: 0 }) {
  if (depth > maxDepth || budget.dirs >= MAX_SCAN_DIRS || budget.files >= MAX_SCAN_FILES) return acc;
  budget.dirs += 1;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (budget.files >= MAX_SCAN_FILES) break;
    const full = path.join(dirPath, e.name);
    if (e.isDirectory()) {
      if (budget.dirs < MAX_SCAN_DIRS) listRecentJsonl(full, maxDepth, depth + 1, acc, budget);
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.jsonl')) {
      budget.files += 1;
      try {
        const st = fs.statSync(full);
        if (st.size > 0) acc.push({ path: full, mtimeMs: st.mtimeMs });
      } catch { /* ignore */ }
    }
  }
  return acc;
}

export function collectLiveContextXray({ codexHome = '', maxSessions = 3 } = {}) {
  try {
    const baseHome = codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const sessionsDir = path.resolve(path.join(baseHome, 'sessions'));
    const now = Date.now();
    const cachedDir = dirListCache.get(sessionsDir);
    let found;
    if (cachedDir && (now - cachedDir.at) < DIR_CACHE_TTL_MS) {
      found = cachedDir.found;
    } else {
      found = listRecentJsonl(sessionsDir).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, Math.max(maxSessions, 8));
      if (dirListCache.size >= 8) dirListCache.delete(dirListCache.keys().next().value);
      dirListCache.set(sessionsDir, { at: now, found });
    }
    const sessions = [];
    for (const f of found.slice(0, maxSessions)) {
      const xr = readCodexRolloutXray(f.path);
      if (xr) sessions.push(xr);
    }
    return {
      active: sessions[0] || null,
      sessions,
    };
  } catch {
    return { active: null, sessions: [] };
  }
}

/**
 * Multi-Fleet Context X-Ray v2 unified adapter contract.
 * Reports honest availability (`ok` | `needs-export` | `api-only`) with `null`
 * metrics when telemetry is unavailable — never fabricates `0`.
 */
export const FLEET_XRAY_ADAPTERS = Object.freeze([
  { tool: 'codex', mode: 'local-jsonl', defaultSubdir: ['.codex', 'sessions'], note: 'Live rollout JSONL parsed incrementally' },
  { tool: 'antigravity', mode: 'needs-export', defaultSubdir: ['.gemini', 'antigravity', 'brain'], note: 'Requires transcript export for exact token breakdown' },
  { tool: 'kimi', mode: 'needs-export', defaultSubdir: ['.kimi-code'], note: 'Session logs lack uniform local token_count schema' },
  { tool: 'deepseek', mode: 'needs-export', defaultSubdir: ['.dsh'], note: 'Use dsh --json output capture to populate metrics' },
  { tool: 'qoder', mode: 'api-only', defaultSubdir: ['.qoder'], note: 'Credit/token usage returned only in CLI JSON response' },
  { tool: 'mimo', mode: 'api-only', defaultSubdir: ['.config', 'mimocode'], note: 'Token/cache telemetry returned only in mimo run --format json' },
  { tool: 'zcode', mode: 'api-only', defaultSubdir: ['.zcode-cli-data'], note: 'Token/cache telemetry returned only in zcode-cli JSON response' },
  { tool: 'workbuddy', mode: 'api-only', defaultSubdir: [], note: 'Token usage returned only in codebuddy --output-format json' },
]);

function countDirEntriesSafe(absDir) {
  try {
    if (!absDir || !fs.existsSync(absDir)) return null;
    const st = fs.statSync(absDir);
    if (!st.isDirectory()) return null;
    return fs.readdirSync(absDir).length;
  } catch {
    return null;
  }
}

export function collectFleetContextXray({ homeDir = os.homedir(), codexHome = '', maxSessions = 3 } = {}) {
  const codexLive = collectLiveContextXray({ codexHome, maxSessions });
  const adapters = FLEET_XRAY_ADAPTERS.map((spec) => {
    if (spec.tool === 'codex') {
      const act = codexLive.active;
      if (act) {
        return {
          tool: 'codex',
          availability: 'ok',
          source: act.source,
          sessionCount: codexLive.sessions.length,
          totalTokens: act.totalTokens,
          contextLimit: act.contextLimit || null,
          fillPercent: act.fillPercent,
          updatedAtUtc: act.updatedAtUtc,
          note: spec.note,
        };
      }
      return {
        tool: 'codex',
        availability: 'needs-export',
        source: 'codex_rollout',
        sessionCount: 0,
        totalTokens: null,
        contextLimit: null,
        fillPercent: null,
        updatedAtUtc: null,
        note: 'No non-empty Codex rollout JSONL sessions found',
      };
    }

    const dirPath = spec.defaultSubdir.length > 0 ? path.join(homeDir, ...spec.defaultSubdir) : '';
    const entryCount = dirPath ? countDirEntriesSafe(dirPath) : null;
    return {
      tool: spec.tool,
      availability: spec.mode === 'api-only' ? 'api-only' : 'needs-export',
      source: dirPath && entryCount !== null ? path.basename(dirPath) : 'unavailable',
      sessionCount: null,
      totalTokens: null,
      contextLimit: null,
      fillPercent: null,
      updatedAtUtc: null,
      note: spec.note,
    };
  });

  const okCount = adapters.filter((a) => a.availability === 'ok').length;
  return {
    schema: 'fleet-context-xray/v2',
    generatedAtUtc: new Date().toISOString(),
    summary: {
      totalTools: adapters.length,
      liveOk: okCount,
      needsExport: adapters.filter((a) => a.availability === 'needs-export').length,
      apiOnly: adapters.filter((a) => a.availability === 'api-only').length,
    },
    adapters,
    codexActive: codexLive.active,
  };
}
