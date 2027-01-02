import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hardenNtfsDaclSync } from './win-safe-io.mjs';
import { redactSecrets } from './redaction.mjs';

/**
 * L1b IO module:
 * - Content-addressed v2.<sha256> incremental usage receipts with fork/worktree overlap reconciliation (DF-TOK-08 / IMP-0234)
 * - Live Codex local rollout rate_limits reader reading at most the last 512 KB (IMP-0211)
 */

const MAX_RECEIPTS_READ = 500;
const MAX_RECEIPT_FILE_BYTES = 128 * 1024;
const MAX_CODEX_FILES_SCAN = 5;
const DEFAULT_CODEX_TAIL_BYTES = 512 * 1024;

function clampNonNegInt(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(1e12, Math.floor(n));
}

function normalizeOptionalCost(costUsd) {
  if (costUsd === null || costUsd === undefined || costUsd === '') return null;
  const n = Number(costUsd);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1e6) / 1e6;
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => stableJson(item)).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

function assertSafeDirChain(dirPath) {
  const abs = path.resolve(dirPath);
  let cur = abs;
  for (let i = 0; i < 64; i += 1) {
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error('USAGE_RECEIPT_UNSAFE_DIR');
      }
    } catch (err) {
      if (err?.message === 'USAGE_RECEIPT_UNSAFE_DIR') throw err;
      if (err?.code !== 'ENOENT') throw err;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return abs;
}

export function buildUsageReceiptV2({
  providerId = '',
  sessionId = '',
  worktreeKey = '',
  cursorStart = 0,
  cursorEnd = 0,
  previousRef = '',
  tokens = {},
  costUsd = null,
  windowStartUtc = '',
  windowEndUtc = '',
} = {}) {
  const cleanPrev = String(previousRef || '').trim();
  if (cleanPrev.startsWith('v1.')) {
    throw new Error('UNHASHED_V1_RECEIPT_FORBIDDEN');
  }
  if (cleanPrev && !/^v2\.[a-f0-9]{64}$/.test(cleanPrev)) {
    throw new Error('INVALID_PREVIOUS_RECEIPT_REF');
  }

  const safeProvider = redactSecrets(String(providerId || 'unknown').trim()).slice(0, 64);
  const safeSession = redactSecrets(String(sessionId || '').trim()).slice(0, 128);
  const safeWorktree = redactSecrets(String(worktreeKey || '').trim()).slice(0, 128);
  const safeStart = clampNonNegInt(cursorStart);
  const safeEnd = Math.max(safeStart, clampNonNegInt(cursorEnd));
  const rawTokens = tokens && typeof tokens === 'object' ? tokens : {};
  const input = clampNonNegInt(rawTokens.input);
  const output = clampNonNegInt(rawTokens.output);
  const cacheRead = clampNonNegInt(rawTokens.cacheRead);
  const total = clampNonNegInt(rawTokens.total) || (input + output + cacheRead);

  const canonical = {
    schemaVersion: 2,
    providerId: safeProvider,
    sessionId: safeSession,
    worktreeKey: safeWorktree,
    cursorStart: safeStart,
    cursorEnd: safeEnd,
    previousRef: cleanPrev,
    tokens: { input, output, cacheRead, total },
    costUsd: normalizeOptionalCost(costUsd),
    windowStartUtc: redactSecrets(String(windowStartUtc || '').trim()).slice(0, 48),
    windowEndUtc: redactSecrets(String(windowEndUtc || '').trim()).slice(0, 48),
  };

  const sha256 = createHash('sha256').update(stableJson(canonical)).digest('hex');
  return {
    ...canonical,
    sha256,
    receiptId: `v2.${sha256}`,
  };
}

/**
 * Builds an OpenTelemetry GenAI Semantic Conventions span payload from a v2 usage receipt.
 * Pure clean-room projection (zero external OTel SDK dependency).
 */
export function buildGenAiOtelSpan(receipt = {}, {
  operationName = 'chat',
  model = '',
  provenance = 'live_cli',
  latencyMs = 0,
  spanName = '',
} = {}) {
  const safeReceipt = receipt && typeof receipt === 'object' ? receipt : {};
  const tokens = safeReceipt.tokens && typeof safeReceipt.tokens === 'object' ? safeReceipt.tokens : {};
  const provider = redactSecrets(String(safeReceipt.providerId || 'unknown').trim()).slice(0, 64) || 'unknown';
  const op = redactSecrets(String(operationName || 'chat').trim()).slice(0, 32) || 'chat';
  const reqModel = redactSecrets(String(model || '').trim()).slice(0, 128) || 'unknown';
  const inputTokens = clampNonNegInt(tokens.input);
  const outputTokens = clampNonNegInt(tokens.output);
  const cacheReadTokens = clampNonNegInt(tokens.cacheRead);
  const totalTokens = clampNonNegInt(tokens.total) || (inputTokens + outputTokens + cacheReadTokens);
  const costUsd = normalizeOptionalCost(safeReceipt.costUsd);
  const durationMs = clampNonNegInt(latencyMs);

  return {
    name: redactSecrets(String(spanName || `gen_ai.${op} ${reqModel}`).trim()).slice(0, 160),
    kind: 'CLIENT',
    durationMs,
    attributes: {
      'gen_ai.system': provider,
      'gen_ai.operation.name': op,
      'gen_ai.request.model': reqModel,
      'gen_ai.usage.input_tokens': inputTokens,
      'gen_ai.usage.output_tokens': outputTokens,
      'gen_ai.usage.cache_read_input_tokens': cacheReadTokens,
      'gen_ai.usage.total_tokens': totalTokens,
      ...(costUsd !== null ? { 'df.cost_usd': costUsd } : {}),
      'df.provenance': redactSecrets(String(provenance || 'live_cli').trim()).slice(0, 48),
      ...(safeReceipt.receiptId ? { 'df.receipt_id': String(safeReceipt.receiptId) } : {}),
    },
  };
}

export function writeUsageReceiptAtomic(dir, receipt) {
  if (!receipt || typeof receipt !== 'object' || !/^v2\.[a-f0-9]{64}$/.test(String(receipt.receiptId || ''))) {
    throw new Error('INVALID_USAGE_RECEIPT_V2');
  }
  const safeDir = assertSafeDirChain(dir);
  fs.mkdirSync(safeDir, { recursive: true });
  assertSafeDirChain(safeDir);

  const sha = receipt.receiptId.slice(3);
  const target = path.join(safeDir, `${sha}.json`);
  try {
    const existing = fs.lstatSync(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('USAGE_RECEIPT_UNSAFE_TARGET');
    }
    return { written: false, deduplicated: true, path: target, receiptId: receipt.receiptId };
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const tmp = path.join(safeDir, `.${sha}.${process.pid}.tmp`);
  const payload = `${JSON.stringify(receipt, null, 2)}\n`;
  let created = false;
  try {
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    created = true;
    hardenNtfsDaclSync(tmp);
    fs.renameSync(tmp, target);
    created = false;
    return { written: true, deduplicated: false, path: target, receiptId: receipt.receiptId };
  } finally {
    if (created) {
      try { fs.unlinkSync(tmp); } catch { /* ignore cleanup error */ }
    }
  }
}

export function reconcileUsageReceipts(receipts = []) {
  const input = Array.isArray(receipts) ? receipts : [];
  const byId = new Map();
  for (const r of input) {
    if (!r || typeof r !== 'object') continue;
    const id = String(r.receiptId || '').trim();
    if (!/^v2\.[a-f0-9]{64}$/.test(id)) continue;
    if (!byId.has(id)) {
      byId.set(id, {
        ...r,
        tokens: {
          input: clampNonNegInt(r.tokens?.input),
          output: clampNonNegInt(r.tokens?.output),
          cacheRead: clampNonNegInt(r.tokens?.cacheRead),
          total: clampNonNegInt(r.tokens?.total),
        },
        costUsd: normalizeOptionalCost(r.costUsd),
      });
    }
  }

  const bySession = new Map();
  const kept = [];
  for (const r of byId.values()) {
    const sess = String(r.sessionId || '').trim();
    if (!sess) {
      kept.push(r);
      continue;
    }
    const key = `${r.providerId || 'unknown'}::${sess}`;
    if (!bySession.has(key)) bySession.set(key, []);
    bySession.get(key).push(r);
  }

  // For each (providerId, sessionId), collapse exact/overlapping cursor ranges
  // across forked/worktree copies by keeping widest span with highest token total.
  for (const group of bySession.values()) {
    group.sort((a, b) => (
      (Number(a.cursorStart) || 0) - (Number(b.cursorStart) || 0)
      || (Number(b.cursorEnd) || 0) - (Number(a.cursorEnd) || 0)
      || (b.tokens.total - a.tokens.total)
    ));
    const accepted = [];
    for (const r of group) {
      const start = clampNonNegInt(r.cursorStart);
      const end = clampNonNegInt(r.cursorEnd);
      const hasRange = end > start;
      if (!hasRange) {
        accepted.push(r);
        continue;
      }
      const covered = accepted.some((prev) => {
        const ps = clampNonNegInt(prev.cursorStart);
        const pe = clampNonNegInt(prev.cursorEnd);
        return pe > ps && start >= ps && end <= pe;
      });
      if (!covered) accepted.push(r);
    }
    kept.push(...accepted);
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let totalTokens = 0;
  let knownCostUsd = 0;
  let unpricedCount = 0;
  for (const r of kept) {
    inputTokens += r.tokens.input;
    outputTokens += r.tokens.output;
    cacheReadTokens += r.tokens.cacheRead;
    totalTokens += r.tokens.total || (r.tokens.input + r.tokens.output + r.tokens.cacheRead);
    if (r.costUsd === null) unpricedCount += 1;
    else knownCostUsd += r.costUsd;
  }
  knownCostUsd = Math.round(knownCostUsd * 1e6) / 1e6;

  return {
    receiptCount: input.length,
    uniqueIdCount: byId.size,
    dedupedCount: kept.length,
    droppedOverlapCount: Math.max(0, byId.size - kept.length),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalTokens,
    knownCostUsd,
    unpricedCount,
    totalCostUsd: unpricedCount > 0 ? null : knownCostUsd,
    receipts: kept,
  };
}

export function readUsageReceiptsDir(dataDir = '') {
  const base = String(dataDir || '').trim();
  if (!base) {
    return {
      available: false,
      receiptCount: 0,
      uniqueIdCount: 0,
      dedupedCount: 0,
      droppedOverlapCount: 0,
      totalTokens: 0,
      knownCostUsd: 0,
      unpricedCount: 0,
      totalCostUsd: 0,
    };
  }
  const usageDir = path.join(path.resolve(base), 'import-usage');
  try {
    assertSafeDirChain(usageDir);
    if (!fs.existsSync(usageDir)) {
      return {
        available: true,
        receiptCount: 0,
        uniqueIdCount: 0,
        dedupedCount: 0,
        droppedOverlapCount: 0,
        totalTokens: 0,
        knownCostUsd: 0,
        unpricedCount: 0,
        totalCostUsd: 0,
      };
    }
    const allEntries = fs.readdirSync(usageDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /^[a-f0-9]{64}\.json$/.test(e.name))
      .map((e) => {
        const full = path.join(usageDir, e.name);
        try {
          const st = fs.lstatSync(full);
          return { name: e.name, full, st, mtimeMs: st.mtimeMs };
        } catch {
          return { name: e.name, full, st: null, mtimeMs: 0 };
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const totalFiles = allEntries.length;
    const truncated = totalFiles > MAX_RECEIPTS_READ;
    const entries = allEntries.slice(0, MAX_RECEIPTS_READ);
    const receipts = [];
    let rejectedCount = 0;
    const rejectedReasons = {};
    const recordReject = (reason) => {
      rejectedCount += 1;
      rejectedReasons[reason] = (rejectedReasons[reason] || 0) + 1;
    };
    for (const e of entries) {
      try {
        if (!e.st) { recordReject('stat_failed'); continue; }
        if (e.st.isSymbolicLink()) { recordReject('symlink_blocked'); continue; }
        if (!e.st.isFile()) { recordReject('not_regular_file'); continue; }
        if (e.st.size > MAX_RECEIPT_FILE_BYTES) { recordReject('oversized'); continue; }
        const parsed = JSON.parse(fs.readFileSync(e.full, 'utf8').replace(/^\uFEFF/, ''));
        receipts.push(parsed);
      } catch {
        recordReject('corrupt_json');
      }
    }
    const summary = reconcileUsageReceipts(receipts);
    return {
      available: true,
      partial: truncated || rejectedCount > 0,
      truncated,
      totalFiles,
      rejectedCount,
      rejectedReasons,
      receiptCount: summary.receiptCount,
      uniqueIdCount: summary.uniqueIdCount,
      dedupedCount: summary.dedupedCount,
      droppedOverlapCount: summary.droppedOverlapCount,
      totalTokens: summary.totalTokens,
      knownCostUsd: summary.knownCostUsd,
      unpricedCount: summary.unpricedCount,
      totalCostUsd: summary.totalCostUsd,
    };
  } catch {
    return {
      available: false,
      receiptCount: 0,
      uniqueIdCount: 0,
      dedupedCount: 0,
      droppedOverlapCount: 0,
      totalTokens: 0,
      knownCostUsd: 0,
      unpricedCount: 0,
      totalCostUsd: null,
    };
  }
}

function listRecentCodexRollouts(sessionsRoot, maxFiles = MAX_CODEX_FILES_SCAN) {
  const candidates = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      const st = fs.lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) return;
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const sorted = [...entries].sort((a, b) => (a.name > b.name ? -1 : a.name < b.name ? 1 : 0));
    for (const ent of sorted) {
      if (candidates.length >= maxFiles * 3) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory() && !ent.isSymbolicLink()) {
        if (/^\d{2,4}$/.test(ent.name)) walk(full, depth + 1);
      } else if (ent.isFile() && !ent.isSymbolicLink() && /^rollout-.*\.jsonl$/i.test(ent.name)) {
        try {
          const st = fs.lstatSync(full);
          if (!st.isSymbolicLink() && st.isFile()) {
            candidates.push({ file: full, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // ignore unreadable candidate
        }
      }
    }
  };
  walk(sessionsRoot, 0);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates.slice(0, maxFiles);
}

function readFileTailUtf8(filePath, maxBytes) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return '';
    const toRead = Math.min(st.size, maxBytes);
    if (toRead <= 0) return '';
    const start = st.size - toRead;
    const buf = Buffer.allocUnsafe(toRead);
    const read = fs.readSync(fd, buf, 0, toRead, start);
    const text = buf.subarray(0, read).toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      return nl >= 0 ? text.slice(nl + 1) : '';
    }
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

function normalizeRateLimitBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const used = Number(bucket.used_percent ?? bucket.usedPercent);
  const winMin = Number(bucket.window_minutes ?? bucket.windowMinutes);
  if (!Number.isFinite(used)) return null;
  const rawReset = bucket.resets_at ?? bucket.resetsAt ?? null;
  let resetsAt = null;
  if (typeof rawReset === 'number' && Number.isFinite(rawReset)) {
    resetsAt = new Date(rawReset > 1e12 ? rawReset : rawReset * 1000).toISOString();
  } else if (typeof rawReset === 'string' && rawReset.trim()) {
    resetsAt = rawReset.trim().slice(0, 48);
  }
  return {
    usedPercent: Math.round(Math.max(0, Math.min(100, used)) * 10) / 10,
    windowMinutes: Number.isFinite(winMin) && winMin > 0 ? Math.round(winMin) : null,
    resetsAt,
  };
}

export function readCodexLocalQuotaSnapshot({
  homeDir = os.homedir(),
  maxTailBytes = DEFAULT_CODEX_TAIL_BYTES,
} = {}) {
  const safeTail = Math.max(4096, Math.min(2 * 1024 * 1024, Math.floor(Number(maxTailBytes) || DEFAULT_CODEX_TAIL_BYTES)));
  const sessionsRoot = path.join(path.resolve(homeDir || os.homedir()), '.codex', 'sessions');
  if (!fs.existsSync(sessionsRoot)) {
    return { available: false, reason: 'CODEX_SESSIONS_MISSING', source: 'codex_local_rollout' };
  }
  const files = listRecentCodexRollouts(sessionsRoot);
  if (!files.length) {
    return { available: false, reason: 'CODEX_ROLLOUT_NOT_FOUND', source: 'codex_local_rollout' };
  }

  for (const cand of files) {
    let tail = '';
    try {
      tail = readFileTailUtf8(cand.file, safeTail);
    } catch {
      continue;
    }
    const lines = tail.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line || !line.startsWith('{') || !line.includes('rate_limits')) continue;
      let evt;
      try {
        evt = JSON.parse(line);
      } catch {
        continue;
      }
      const rl = evt?.payload?.rate_limits ?? evt?.rate_limits ?? null;
      if (!rl || typeof rl !== 'object') continue;
      const primary = normalizeRateLimitBucket(rl.primary);
      const secondary = normalizeRateLimitBucket(rl.secondary);
      if (!primary && !secondary) continue;
      const ts = typeof evt?.timestamp === 'string' ? evt.timestamp : new Date(cand.mtimeMs).toISOString();
      return {
        available: true,
        source: 'codex_local_rollout',
        file: path.basename(cand.file),
        primary,
        secondary,
        updatedAtUtc: ts,
      };
    }
  }

  return { available: false, reason: 'CODEX_RATE_LIMITS_NOT_FOUND', source: 'codex_local_rollout' };
}
