import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';

let _sqliteDatabaseSyncPromise = null;
async function getSqliteDatabaseSync() {
  if (!_sqliteDatabaseSyncPromise) {
    _sqliteDatabaseSyncPromise = import('node:sqlite')
      .then((mod) => (typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null))
      .catch(() => null);
  }
  return await _sqliteDatabaseSyncPromise;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SESSION_FILES = 250;
const MAX_TELEMETRY_CACHE_ENTRIES = 3200;
const parsedFileCache = new Map();

export function clearTelemetryFileCache() {
  parsedFileCache.clear();
}

function getCachedFileEntry(cacheKey) {
  const entry = parsedFileCache.get(cacheKey);
  if (entry !== undefined) {
    parsedFileCache.delete(cacheKey);
    parsedFileCache.set(cacheKey, entry);
  }
  return entry;
}

function setCachedFileEntry(cacheKey, entry) {
  if (parsedFileCache.has(cacheKey)) {
    parsedFileCache.delete(cacheKey);
  } else if (parsedFileCache.size >= MAX_TELEMETRY_CACHE_ENTRIES) {
    const oldestKey = parsedFileCache.keys().next().value;
    if (oldestKey !== undefined) parsedFileCache.delete(oldestKey);
  }
  parsedFileCache.set(cacheKey, entry);
}

async function readJsonlLinesStreaming(filePath, onLine) {
  const stream = fsSync.createReadStream(filePath, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let lineIndex = 0;
  try {
    for await (const line of rl) {
      onLine(line, lineIndex++);
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}

function createEmptyBucket() {
  return {
    inputTokens: 0,
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    sessions: 0,
    recordedCostUsd: 0,
    estimatedApiCostUsd: 0,
    cacheSavingsUsd: 0,
    cacheHitPercent: 0,
  };
}

function createWindowedStats() {
  return {
    today: createEmptyBucket(),
    week: createEmptyBucket(),
    month: createEmptyBucket(),
    allTime: createEmptyBucket(),
  };
}

function finalizeBucket(b) {
  const promptDenom = b.uncachedInputTokens + b.cachedInputTokens + b.cacheWriteTokens;
  b.cacheHitPercent = promptDenom > 0 ? Math.round((b.cachedInputTokens / promptDenom) * 1000) / 10 : 0;
  b.recordedCostUsd = Math.round(b.recordedCostUsd * 10000) / 10000;
  b.estimatedApiCostUsd = Math.round(b.estimatedApiCostUsd * 10000) / 10000;
  b.cacheSavingsUsd = Math.round((b.cacheSavingsUsd || 0) * 10000) / 10000;
  return b;
}

function finalizeWindowed(w) {
  finalizeBucket(w.today);
  finalizeBucket(w.week);
  finalizeBucket(w.month);
  finalizeBucket(w.allTime);
  return w;
}

export function resolvePricingRate({ providerId, modelId, pricingCatalog, customPricing = {} }) {
  const pid = String(providerId || '').toLowerCase();
  const mid = String(modelId || 'default').trim() || 'default';
  const rates = pricingCatalog?.rates || {};

  const exactCustomKey = `${pid}:${mid}`;
  if (customPricing[exactCustomKey]) {
    return { ...customPricing[exactCustomKey], key: exactCustomKey, rateSource: 'custom_override' };
  }
  if (customPricing[mid]) {
    return { ...customPricing[mid], key: mid, rateSource: 'custom_override' };
  }

  if (rates[exactCustomKey]) {
    return { ...rates[exactCustomKey], billingMode: rates[exactCustomKey].billingModeDefault || 'subscription_included', key: exactCustomKey, rateSource: 'reference_catalog' };
  }

  // Longest prefix match inside provider namespace
  const sortedKeys = Object.keys(rates)
    .filter((k) => k.startsWith(`${pid}:`))
    .sort((a, b) => b.length - a.length);
  const lowMid = mid.toLowerCase();
  for (const k of sortedKeys) {
    const suffix = k.slice(pid.length + 1).toLowerCase();
    if (suffix !== 'default' && lowMid.startsWith(suffix)) {
      const r = rates[k];
      return {
        inputPer1M: Number(r.inputPer1M || 0),
        cachedInputPer1M: Number(r.cachedInputPer1M || 0),
        outputPer1M: Number(r.outputPer1M || 0),
        billingMode: r.billingModeDefault || 'subscription_included',
        key: k,
        rateSource: 'reference_catalog',
      };
    }
  }

  const fb = rates[`${pid}:default`];
  if (fb) {
    return {
      inputPer1M: Number(fb.inputPer1M || 0),
      cachedInputPer1M: Number(fb.cachedInputPer1M || 0),
      outputPer1M: Number(fb.outputPer1M || 0),
      billingMode: fb.billingModeDefault || 'subscription_included',
      key: `${pid}:default`,
      rateSource: 'provider_fallback',
    };
  }

  return {
    inputPer1M: 0,
    cachedInputPer1M: 0,
    outputPer1M: 0,
    billingMode: 'api_payg',
    key: exactCustomKey,
    rateSource: 'unconfigured',
  };
}

export function estimateCostUsd(usage, rate) {
  if (!rate) return 0;
  // Honor explicit uncachedInputTokens when provided instead of re-subtracting cachedInputTokens
  const cached = Math.max(0, Number(usage.cachedInputTokens || 0));
  const rawInput = Math.max(0, Number(usage.inputTokens || 0));
  const hasExplicitUncached =
    usage.uncachedInputTokens !== undefined &&
    usage.uncachedInputTokens !== null &&
    Number.isFinite(Number(usage.uncachedInputTokens));
  const nonCached = hasExplicitUncached
    ? Math.max(0, Number(usage.uncachedInputTokens))
    : Math.max(0, rawInput >= cached ? rawInput - cached : rawInput);
  const cacheWrite = Math.max(0, Number(usage.cacheWriteTokens || 0));
  const output = Math.max(0, Number(usage.outputTokens || 0));

  const cost =
    ((nonCached + cacheWrite) * Number(rate.inputPer1M || 0) +
      cached * Number(rate.cachedInputPer1M || 0) +
      output * Number(rate.outputPer1M || 0)) /
    1_000_000;
  return Number.isFinite(cost) ? cost : 0;
}

export function estimateCacheSavingsUsd(usage, rate) {
  if (!rate) return 0;
  const cached = Math.max(0, Number(usage.cachedInputTokens || 0));
  const diffPer1M = Math.max(0, Number(rate.inputPer1M || 0) - Number(rate.cachedInputPer1M || 0));
  const saved = (cached * diffPer1M) / 1_000_000;
  return Number.isFinite(saved) ? saved : 0;
}

function addUsageToBucket(bucket, usage, estCost, cacheSaved = 0, isNewSession = false) {
  const rawIn = Number(usage.inputTokens || 0);
  const cachedIn = Number(usage.cachedInputTokens || 0);
  const uncachedIn = usage.uncachedInputTokens !== undefined
    ? Math.max(0, Number(usage.uncachedInputTokens || 0))
    : Math.max(0, rawIn >= cachedIn ? rawIn - cachedIn : rawIn);
  bucket.inputTokens += rawIn;
  bucket.uncachedInputTokens += uncachedIn;
  bucket.cachedInputTokens += cachedIn;
  bucket.cacheWriteTokens += Number(usage.cacheWriteTokens || 0);
  bucket.outputTokens += Number(usage.outputTokens || 0);
  bucket.reasoningOutputTokens += Number(usage.reasoningOutputTokens || 0);
  bucket.totalTokens += Number(usage.totalTokens || 0);
  if (isNewSession) bucket.sessions += 1;
  bucket.recordedCostUsd += Number(usage.recordedCostUsd || 0);
  bucket.estimatedApiCostUsd += Number(estCost || 0);
  bucket.cacheSavingsUsd += Number(cacheSaved || 0);
}

function addUsageToWindows(windowed, tsMs, nowMs, todayStartMs, usage, estCost, cacheSaved = 0, isNewSession = false) {
  addUsageToBucket(windowed.allTime, usage, estCost, cacheSaved, isNewSession);
  if (tsMs >= todayStartMs) addUsageToBucket(windowed.today, usage, estCost, cacheSaved, isNewSession);
  if (tsMs >= nowMs - 7 * DAY_MS) addUsageToBucket(windowed.week, usage, estCost, cacheSaved, isNewSession);
  if (tsMs >= nowMs - 30 * DAY_MS) addUsageToBucket(windowed.month, usage, estCost, cacheSaved, isNewSession);
}

export async function listJsonlFilesSorted(rootDir, limit = MAX_SESSION_FILES) {
  const found = [];
  async function walk(dir, depth) {
    if (depth > 5) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        try {
          const st = await fs.stat(full);
          found.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {}
      }
    }
  }
  await walk(rootDir, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return {
    files: found.slice(0, limit),
    totalFilesFound: found.length,
    partial: found.length > limit,
  };
}

export async function collectCodexTelemetry({ codexHome, nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES }) {
  const baseHome = codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const sessionsDir = path.join(baseHome, 'sessions');
  const { files, totalFilesFound, partial } = await listJsonlFilesSorted(sessionsDir, maxFiles);

  const records = [];
  let latestRateLimits = null;
  let latestRateLimitTs = 0;

  for (const fileInfo of files) {
    const cacheKey = `codex:${fileInfo.path}`;
    const cached = parsedFileCache.get(cacheKey);
    let parsed;
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      parsed = cached.parsed;
    } else {
      let sessionModel = 'codex-default';
      let lastTokenPayload = null;
      let lastEventTs = fileInfo.mtimeMs;
      let sessionContextWindow = 0;
      let fileLatestRateLimits = null;
      let fileLatestRateLimitTs = 0;

      try {
        await readJsonlLinesStreaming(fileInfo.path, (line) => {
          if (!line || line[0] !== '{') return;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            return;
          }
          if (obj.timestamp) {
            const parsedTs = Date.parse(obj.timestamp);
            if (Number.isFinite(parsedTs)) lastEventTs = parsedTs;
          }
          if (obj.type === 'turn_context' && obj.payload?.model) {
            sessionModel = String(obj.payload.model).trim() || sessionModel;
          }
          if (obj.type === 'event_msg' && obj.payload?.type === 'token_count') {
            lastTokenPayload = obj.payload;
            if (obj.payload?.info?.model_context_window) {
              sessionContextWindow = Number(obj.payload.info.model_context_window) || sessionContextWindow;
            }
            if (obj.payload?.rate_limits && lastEventTs >= fileLatestRateLimitTs) {
              fileLatestRateLimitTs = lastEventTs;
              fileLatestRateLimits = obj.payload.rate_limits;
            }
          }
        });
      } catch {
        continue;
      }

      const total = lastTokenPayload?.info?.total_token_usage;
      let record = null;
      if (total && typeof total === 'object') {
        const inputTokens = Number(total.input_tokens || 0);
        const cachedInputTokens = Number(total.cached_input_tokens || 0);
        const cacheWriteTokens = Number(total.cache_write_input_tokens || 0);
        const outputTokens = Number(total.output_tokens || 0);
        const reasoningOutputTokens = Number(total.reasoning_output_tokens || 0);
        const totalTokens = Number(total.total_tokens || inputTokens + outputTokens);
        if (totalTokens > 0 || inputTokens > 0) {
          record = {
            providerId: 'codex',
            modelId: sessionModel,
            tsMs: lastEventTs,
            contextWindow: sessionContextWindow,
            usage: {
              inputTokens,
              uncachedInputTokens: Math.max(0, inputTokens - cachedInputTokens),
              cachedInputTokens,
              cacheWriteTokens,
              outputTokens,
              reasoningOutputTokens,
              totalTokens,
              recordedCostUsd: 0,
            },
          };
        }
      }
      parsed = { record, fileLatestRateLimits, fileLatestRateLimitTs };
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, parsed });
    }

    if (parsed.fileLatestRateLimits && parsed.fileLatestRateLimitTs >= latestRateLimitTs) {
      latestRateLimitTs = parsed.fileLatestRateLimitTs;
      latestRateLimits = parsed.fileLatestRateLimits;
    }
    if (parsed.record) {
      records.push(parsed.record);
    }
  }

  let rateLimits = null;
  if (latestRateLimits && typeof latestRateLimits === 'object') {
    const primary = latestRateLimits.primary
      ? {
          usedPercent: Number(latestRateLimits.primary.used_percent || 0),
          remainingPercent: Math.max(0, Math.round((100 - Number(latestRateLimits.primary.used_percent || 0)) * 10) / 10),
          windowMinutes: Number(latestRateLimits.primary.window_minutes || 0),
          resetsAtIso: latestRateLimits.primary.resets_at
            ? new Date(Number(latestRateLimits.primary.resets_at) * 1000).toISOString()
            : '',
        }
      : null;
    const secondary = latestRateLimits.secondary
      ? {
          usedPercent: Number(latestRateLimits.secondary.used_percent || 0),
          remainingPercent: Math.max(0, Math.round((100 - Number(latestRateLimits.secondary.used_percent || 0)) * 10) / 10),
          windowMinutes: Number(latestRateLimits.secondary.window_minutes || 0),
          resetsAtIso: latestRateLimits.secondary.resets_at
            ? new Date(Number(latestRateLimits.secondary.resets_at) * 1000).toISOString()
            : '',
        }
      : null;
    rateLimits = {
      planType: String(latestRateLimits.plan_type || ''),
      limitId: String(latestRateLimits.limit_id || 'codex'),
      primary,
      secondary,
      credits: latestRateLimits.credits || null,
      spendControlReached: latestRateLimits.spend_control_reached ?? null,
      capturedAtIso: latestRateLimitTs ? new Date(latestRateLimitTs).toISOString() : '',
    };
  }

  return {
    providerId: 'codex',
    source: files.length > 0 ? 'codex_sessions_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    rateLimits,
    nowMs,
    todayStartMs,
  };
}

export async function collectClaudeTelemetry({ claudeHome, nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES }) {
  const baseHome = claudeHome || path.join(os.homedir(), '.claude');
  const projectsDir = path.join(baseHome, 'projects');
  const { files, totalFilesFound, partial } = await listJsonlFilesSorted(projectsDir, maxFiles);

  const records = [];
  for (const fileInfo of files) {
    const cacheKey = `claude:${fileInfo.path}`;
    const cached = parsedFileCache.get(cacheKey);
    let fileRecords;
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      fileRecords = cached.fileRecords;
    } else {
      // Deduplicate streaming assistant message chunks by message.id
      const messagesById = new Map();
      let sessionModel = 'claude-default';

      try {
        await readJsonlLinesStreaming(fileInfo.path, (line, lineIdx) => {
          if (!line || line[0] !== '{') return;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            return;
          }
          if (obj.type !== 'assistant' || !obj.message || typeof obj.message !== 'object') return;
          const model = String(obj.message.model || '').trim();
          if (!model || model === '<synthetic>') return;
          sessionModel = model;
          const u = obj.message.usage;
          if (!u || typeof u !== 'object') return;

          const msgId = String(obj.message.id || obj.uuid || `line-${lineIdx}`);
          const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : fileInfo.mtimeMs;
          const inputTokens = Number(u.input_tokens || 0);
          const cachedInputTokens = Number(u.cache_read_input_tokens || 0);
          const cacheWriteTokens = Number(u.cache_creation_input_tokens || 0);
          const outputTokens = Number(u.output_tokens || 0);
          const totalTokens = inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;
          const costUsd = Number(obj.costUSD || u.cost_usd || 0) || 0;

          messagesById.set(msgId, {
            modelId: model,
            tsMs: Number.isFinite(tsMs) ? tsMs : fileInfo.mtimeMs,
            inputTokens,
            cachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            totalTokens,
            costUsd,
          });
        });
      } catch {
        continue;
      }

      fileRecords = [];
      if (messagesById.size > 0) {
        // Group per model within session
        const byModel = new Map();
        for (const msg of messagesById.values()) {
          const cur = byModel.get(msg.modelId) || {
            modelId: msg.modelId,
            tsMs: msg.tsMs,
            inputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            recordedCostUsd: 0,
          };
          cur.tsMs = Math.max(cur.tsMs, msg.tsMs);
          cur.inputTokens += msg.inputTokens;
          cur.cachedInputTokens += msg.cachedInputTokens;
          cur.cacheWriteTokens += msg.cacheWriteTokens;
          cur.outputTokens += msg.outputTokens;
          cur.totalTokens += msg.totalTokens;
          cur.recordedCostUsd += msg.costUsd;
          byModel.set(msg.modelId, cur);
        }

        for (const agg of byModel.values()) {
          if (agg.totalTokens <= 0) continue;
          fileRecords.push({
            providerId: 'claude',
            modelId: agg.modelId || sessionModel,
            tsMs: agg.tsMs,
            contextWindow: 0,
            usage: {
              inputTokens: agg.inputTokens,
              uncachedInputTokens: agg.inputTokens,
              cachedInputTokens: agg.cachedInputTokens,
              cacheWriteTokens: agg.cacheWriteTokens,
              outputTokens: agg.outputTokens,
              reasoningOutputTokens: 0,
              totalTokens: agg.totalTokens,
              recordedCostUsd: agg.recordedCostUsd,
            },
          });
        }
      }
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords });
    }
    if (fileRecords.length > 0) {
      records.push(...fileRecords);
    }
  }

  return {
    providerId: 'claude',
    source: files.length > 0 ? 'claude_projects_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    nowMs,
    todayStartMs,
  };
}

export async function collectWorkBuddyTelemetry({ codebuddyHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
  const baseHome = codebuddyHome || path.join(os.homedir(), '.codebuddy');
  const projectsDir = path.join(baseHome, 'projects');
  const { files, totalFilesFound, partial } = await listJsonlFilesSorted(projectsDir, maxFiles);

  const records = [];
  for (const fileInfo of files) {
    const cacheKey = `workbuddy:${fileInfo.path}`;
    const cached = parsedFileCache.get(cacheKey);
    let fileRecords;
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      fileRecords = cached.fileRecords;
    } else {
      const messagesById = new Map();
      try {
        await readJsonlLinesStreaming(fileInfo.path, (line, lineIdx) => {
          if (!line || line[0] !== '{') return;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            return;
          }
          if (obj.type !== 'message' || obj.role !== 'assistant') return;
          const pd = obj.providerData || {};
          const raw = pd.rawUsage || {};
          const u = pd.usage || {};
          const model = String(pd.model || pd.requestModelId || raw.model_calls?.[0]?.model || 'default-model').trim();
          const promptTokens = Number(raw.prompt_tokens ?? u.inputTokens ?? 0);
          const cachedInputTokens = Number(
            raw.prompt_cache_hit_tokens
            ?? raw.prompt_tokens_details?.cached_tokens
            ?? raw.cache_read_input_tokens
            ?? u.inputTokensDetails?.[0]?.cached_tokens
            ?? 0,
          );
          const cacheWriteTokens = Number(raw.prompt_cache_write_tokens ?? raw.cache_creation_input_tokens ?? 0);
          const outputTokens = Number(raw.completion_tokens ?? u.outputTokens ?? 0);
          const reasoningOutputTokens = Number(raw.completion_thinking_tokens ?? u.outputTokensDetails?.[0]?.reasoning_tokens ?? 0);
          const totalTokens = Number(raw.total_tokens ?? u.totalTokens ?? (promptTokens + outputTokens));
          if (totalTokens <= 0 && promptTokens <= 0) return;

          const msgId = String(obj.id || pd.messageId || `wb-line-${lineIdx}`);
          const tsNum = Number(obj.timestamp);
          const tsMs = Number.isFinite(tsNum) && tsNum > 0 ? tsNum : fileInfo.mtimeMs;
          const uncachedInputTokens = raw.prompt_cache_miss_tokens !== undefined
            ? Math.max(0, Number(raw.prompt_cache_miss_tokens))
            : Math.max(0, promptTokens >= cachedInputTokens ? promptTokens - cachedInputTokens : promptTokens);

          messagesById.set(msgId, {
            modelId: model,
            tsMs,
            inputTokens: promptTokens,
            uncachedInputTokens,
            cachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            reasoningOutputTokens,
            totalTokens,
          });
        });
      } catch {
        continue;
      }

      fileRecords = [];
      if (messagesById.size > 0) {
        const byModel = new Map();
        for (const msg of messagesById.values()) {
          const cur = byModel.get(msg.modelId) || {
            modelId: msg.modelId,
            tsMs: msg.tsMs,
            inputTokens: 0,
            uncachedInputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: 0,
          };
          cur.tsMs = Math.max(cur.tsMs, msg.tsMs);
          cur.inputTokens += msg.inputTokens;
          cur.uncachedInputTokens += msg.uncachedInputTokens;
          cur.cachedInputTokens += msg.cachedInputTokens;
          cur.cacheWriteTokens += msg.cacheWriteTokens;
          cur.outputTokens += msg.outputTokens;
          cur.reasoningOutputTokens += msg.reasoningOutputTokens;
          cur.totalTokens += msg.totalTokens;
          byModel.set(msg.modelId, cur);
        }
        for (const agg of byModel.values()) {
          if (agg.totalTokens <= 0) continue;
          fileRecords.push({
            providerId: 'workbuddy-ai',
            modelId: agg.modelId,
            tsMs: agg.tsMs,
            contextWindow: 0,
            usage: {
              inputTokens: agg.inputTokens,
              uncachedInputTokens: agg.uncachedInputTokens,
              cachedInputTokens: agg.cachedInputTokens,
              cacheWriteTokens: agg.cacheWriteTokens,
              outputTokens: agg.outputTokens,
              reasoningOutputTokens: agg.reasoningOutputTokens,
              totalTokens: agg.totalTokens,
              recordedCostUsd: 0,
            },
          });
        }
      }
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords });
    }
    if (fileRecords.length > 0) records.push(...fileRecords);
  }

  return {
    providerId: 'workbuddy-ai',
    source: files.length > 0 ? 'codebuddy_projects_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    nowMs,
    todayStartMs,
  };
}

const ALLOWED_MIMO_PROVIDERS = new Set(['mimo-desktop', 'xiaomi', 'mimo', 'mimorouter']);

export async function collectXiaomiMimoTelemetry({ mimocodeDataDir = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseDir = mimocodeDataDir || path.join(os.homedir(), '.local', 'share', 'mimocode');
  const dbPath = path.join(baseDir, 'mimocode.db');

  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
  } catch {
    return {
      providerId: 'xiaomi-mimo',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      records: [],
      nowMs,
      todayStartMs,
    };
  }

  let walStat = null;
  try {
    walStat = await fs.stat(`${dbPath}-wal`);
  } catch {}

  const cacheKey = `xiaomi-mimo:${dbPath}`;
  const cached = parsedFileCache.get(cacheKey);
  const sigMtime = `${dbStat.mtimeMs}:${walStat?.mtimeMs || 0}`;
  const sigSize = `${dbStat.size}:${walStat?.size || 0}`;
  let records;
  let sessionCount = 0;

  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    records = cached.records;
    sessionCount = cached.sessionCount;
  } else {
    records = [];
    const sessionModelAgg = new Map();
    const seenSessions = new Set();
    let db = null;
    try {
      const SqliteDb = await getSqliteDatabaseSync();
      if (!SqliteDb) throw new Error('NODE_SQLITE_UNAVAILABLE');
      db = new SqliteDb(dbPath, { readOnly: true });
      const rows = db.prepare('SELECT session_id, time_created, data FROM message').all();
      for (const row of rows) {
        if (!row?.data) continue;
        let obj;
        try {
          obj = JSON.parse(row.data);
        } catch {
          continue;
        }
        if (obj?.role !== 'assistant' || !obj.tokens || typeof obj.tokens !== 'object') continue;
        const rawProvider = String(obj.providerID || '').trim().toLowerCase();
        if (!ALLOWED_MIMO_PROVIDERS.has(rawProvider)) continue;

        const modelId = String(obj.modelID || 'mimo-v2.6-flash').trim() || 'mimo-v2.6-flash';
        const sid = String(row.session_id || 'default');
        const tsMs = Number(obj.time?.completed || obj.time?.created || row.time_created || dbStat.mtimeMs);
        const t = obj.tokens;
        const uncachedInputTokens = Math.max(0, Number(t.input || 0));
        const cachedInputTokens = Math.max(0, Number(t.cache?.read || 0));
        const cacheWriteTokens = Math.max(0, Number(t.cache?.write || 0));
        const inputTokens = uncachedInputTokens + cachedInputTokens + cacheWriteTokens;
        const outputTokens = Math.max(0, Number(t.output || 0));
        const reasoningOutputTokens = Math.max(0, Number(t.reasoning || 0));
        const computedTotal = inputTokens + outputTokens + reasoningOutputTokens;
        const totalTokens = Math.max(0, Number(t.total || 0), computedTotal);
        if (totalTokens <= 0) continue;

        seenSessions.add(sid);
        const aggKey = `${sid}::${modelId}`;
        const cur = sessionModelAgg.get(aggKey) || {
          modelId,
          tsMs: Number.isFinite(tsMs) ? tsMs : dbStat.mtimeMs,
          inputTokens: 0,
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
          recordedCostUsd: 0,
        };
        if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
        cur.inputTokens += inputTokens;
        cur.uncachedInputTokens += uncachedInputTokens;
        cur.cachedInputTokens += cachedInputTokens;
        cur.cacheWriteTokens += cacheWriteTokens;
        cur.outputTokens += outputTokens;
        cur.reasoningOutputTokens += reasoningOutputTokens;
        cur.totalTokens += totalTokens;
        cur.recordedCostUsd += Number(obj.cost || 0) || 0;
        sessionModelAgg.set(aggKey, cur);
      }
      sessionCount = seenSessions.size;
      for (const agg of sessionModelAgg.values()) {
        records.push({
          providerId: 'xiaomi-mimo',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: 1048576,
          usage: {
            inputTokens: agg.inputTokens,
            uncachedInputTokens: agg.uncachedInputTokens,
            cachedInputTokens: agg.cachedInputTokens,
            cacheWriteTokens: agg.cacheWriteTokens,
            outputTokens: agg.outputTokens,
            reasoningOutputTokens: agg.reasoningOutputTokens,
            totalTokens: agg.totalTokens,
            recordedCostUsd: agg.recordedCostUsd,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: sigMtime, size: sigSize, records, sessionCount });
    } catch {
      records = [];
      sessionCount = 0;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  return {
    providerId: 'xiaomi-mimo',
    source: records.length > 0 ? 'mimocode_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: false,
    records,
    nowMs,
    todayStartMs,
  };
}

export async function collectQoderTelemetry({ qoderHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
  const baseHome = qoderHome || path.join(os.homedir(), '.qoder');
  const projectsDir = path.join(baseHome, 'projects');
  const { files, totalFilesFound, partial } = await listJsonlFilesSorted(projectsDir, maxFiles);

  const records = [];
  for (const fileInfo of files) {
    const cacheKey = `qoder:${fileInfo.path}`;
    const cached = parsedFileCache.get(cacheKey);
    let fileRecords;
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      fileRecords = cached.fileRecords;
    } else {
      const messagesById = new Map();
      try {
        await readJsonlLinesStreaming(fileInfo.path, (line, lineIdx) => {
          if (!line || line[0] !== '{') return;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            return;
          }
          if (obj.type !== 'assistant' || !obj.message || typeof obj.message !== 'object') return;
          const u = obj.message.usage;
          if (!u || typeof u !== 'object') return;
          const modelId = String(obj.message.model || 'hmodel').trim() || 'hmodel';
          const msgId = String(obj.message.id || obj.uuid || `line-${lineIdx}`);
          const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : fileInfo.mtimeMs;

          const uncachedInputTokens = Math.max(0, Number(u.input_tokens || 0));
          const cachedInputTokens = Math.max(0, Number(u.cache_read_input_tokens || 0));
          const cacheWriteTokens = Math.max(0, Number(u.cache_creation_input_tokens || 0));
          const inputTokens = uncachedInputTokens + cachedInputTokens + cacheWriteTokens;
          const outputTokens = Math.max(0, Number(u.output_tokens || 0));
          const totalTokens = inputTokens + outputTokens;
          const costUsd = Number(obj.costUSD || u.cost_usd || 0) || 0;
          const credits = Number(u.credits || 0) || 0;

          messagesById.set(msgId, {
            modelId,
            tsMs: Number.isFinite(tsMs) ? tsMs : fileInfo.mtimeMs,
            inputTokens,
            uncachedInputTokens,
            cachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            totalTokens,
            costUsd,
            credits,
          });
        });
      } catch {
        continue;
      }

      fileRecords = [];
      if (messagesById.size > 0) {
        const byModel = new Map();
        for (const msg of messagesById.values()) {
          const cur = byModel.get(msg.modelId) || {
            modelId: msg.modelId,
            tsMs: msg.tsMs,
            inputTokens: 0,
            uncachedInputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            costUsd: 0,
            credits: 0,
            messagesCount: 0,
          };
          cur.tsMs = Math.max(cur.tsMs, msg.tsMs);
          cur.inputTokens += msg.inputTokens;
          cur.uncachedInputTokens += msg.uncachedInputTokens;
          cur.cachedInputTokens += msg.cachedInputTokens;
          cur.cacheWriteTokens += msg.cacheWriteTokens;
          cur.outputTokens += msg.outputTokens;
          cur.totalTokens += msg.totalTokens;
          cur.costUsd += msg.costUsd;
          cur.credits += msg.credits;
          cur.messagesCount += 1;
          byModel.set(msg.modelId, cur);
        }
        for (const agg of byModel.values()) {
          if (agg.totalTokens <= 0 && agg.messagesCount <= 0) continue;
          fileRecords.push({
            providerId: 'qoder',
            modelId: agg.modelId,
            tsMs: agg.tsMs,
            contextWindow: agg.modelId === 'qmodel_latest' ? 200000 : 1000000,
            usage: {
              inputTokens: agg.inputTokens,
              uncachedInputTokens: agg.uncachedInputTokens,
              cachedInputTokens: agg.cachedInputTokens,
              cacheWriteTokens: agg.cacheWriteTokens,
              outputTokens: agg.outputTokens,
              reasoningOutputTokens: 0,
              totalTokens: agg.totalTokens,
              recordedCostUsd: agg.costUsd,
              credits: agg.credits,
            },
          });
        }
      }
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords });
    }
    if (fileRecords.length > 0) records.push(...fileRecords);
  }

  return {
    providerId: 'qoder',
    source: files.length > 0 ? 'qoder_projects_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    nowMs,
    todayStartMs,
  };
}

export async function collectGitHubCopilotTelemetry({ copilotHome = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = copilotHome || path.join(os.homedir(), '.copilot');
  const dbPath = path.join(baseHome, 'session-store.db');
  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
    if (!dbStat.isFile()) dbStat = null;
  } catch {
    dbStat = null;
  }

  if (!dbStat) {
    return {
      providerId: 'github-copilot',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      records: [],
      nowMs,
      todayStartMs,
    };
  }

  let walStat = null;
  try {
    walStat = await fs.stat(`${dbPath}-wal`);
  } catch {}

  const cacheKey = `github-copilot:${dbPath}`;
  const cached = parsedFileCache.get(cacheKey);
  const sigMtime = `${dbStat.mtimeMs}:${walStat?.mtimeMs || 0}`;
  const sigSize = `${dbStat.size}:${walStat?.size || 0}`;
  let records;
  let sessionCount = 0;

  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    records = cached.records;
    sessionCount = cached.sessionCount;
  } else {
    records = [];
    const sessionModelAgg = new Map();
    const seenSessions = new Set();
    let db = null;
    try {
      const SqliteDb = await getSqliteDatabaseSync();
      if (!SqliteDb) throw new Error('NODE_SQLITE_UNAVAILABLE');
      db = new SqliteDb(dbPath, { readOnly: true });
      const rows = db.prepare(`
        SELECT session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, request_multiplier, created_at
        FROM assistant_usage_events
      `).all();
      for (const row of rows) {
        const modelId = String(row?.model || 'auto').trim() || 'auto';
        const sid = String(row?.session_id || 'default');
        const tsMs = row?.created_at ? Date.parse(row.created_at) : dbStat.mtimeMs;

        // Verified against ~/.copilot/session-store.db token_details_json:
        // input_tokens ALREADY includes cache_read_tokens + cache_write_tokens.
        const inputTokens = Math.max(0, Number(row?.input_tokens || 0));
        const cachedInputTokens = Math.max(0, Number(row?.cache_read_tokens || 0));
        const cacheWriteTokens = Math.max(0, Number(row?.cache_write_tokens || 0));
        const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens - cacheWriteTokens);
        const outputTokens = Math.max(0, Number(row?.output_tokens || 0));
        const reasoningOutputTokens = Math.max(0, Number(row?.reasoning_tokens || 0));
        const totalTokens = inputTokens + outputTokens;
        if (totalTokens <= 0) continue;

        seenSessions.add(sid);
        const aggKey = `${sid}::${modelId}`;
        const cur = sessionModelAgg.get(aggKey) || {
          modelId,
          tsMs: Number.isFinite(tsMs) ? tsMs : dbStat.mtimeMs,
          inputTokens: 0,
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
        };
        if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
        cur.inputTokens += inputTokens;
        cur.uncachedInputTokens += uncachedInputTokens;
        cur.cachedInputTokens += cachedInputTokens;
        cur.cacheWriteTokens += cacheWriteTokens;
        cur.outputTokens += outputTokens;
        cur.reasoningOutputTokens += reasoningOutputTokens;
        cur.totalTokens += totalTokens;
        sessionModelAgg.set(aggKey, cur);
      }
      sessionCount = seenSessions.size;
      for (const agg of sessionModelAgg.values()) {
        records.push({
          providerId: 'github-copilot',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: 200000,
          usage: {
            inputTokens: agg.inputTokens,
            uncachedInputTokens: agg.uncachedInputTokens,
            cachedInputTokens: agg.cachedInputTokens,
            cacheWriteTokens: agg.cacheWriteTokens,
            outputTokens: agg.outputTokens,
            reasoningOutputTokens: agg.reasoningOutputTokens,
            totalTokens: agg.totalTokens,
            recordedCostUsd: 0,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: sigMtime, size: sigSize, records, sessionCount });
    } catch {
      records = [];
      sessionCount = 0;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  return {
    providerId: 'github-copilot',
    source: records.length > 0 ? 'copilot_session_store_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: false,
    records,
    nowMs,
    todayStartMs,
  };
}

export async function collectZCodeTelemetry({ zcodeHome = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = zcodeHome || path.join(os.homedir(), '.zcode');
  const dbPath = path.join(baseHome, 'cli', 'db', 'db.sqlite');
  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
    if (!dbStat.isFile()) dbStat = null;
  } catch {
    dbStat = null;
  }

  if (!dbStat) {
    return {
      providerId: 'zcode',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      records: [],
      nowMs,
      todayStartMs,
    };
  }

  let walStat = null;
  try {
    walStat = await fs.stat(`${dbPath}-wal`);
  } catch {}

  const cacheKey = `zcode:${dbPath}`;
  const cached = parsedFileCache.get(cacheKey);
  const sigMtime = `${dbStat.mtimeMs}:${walStat?.mtimeMs || 0}`;
  const sigSize = `${dbStat.size}:${walStat?.size || 0}`;
  let records;
  let sessionCount = 0;

  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    records = cached.records;
    sessionCount = cached.sessionCount;
  } else {
    records = [];
    const sessionModelAgg = new Map();
    const seenSessions = new Set();
    let db = null;
    try {
      const SqliteDb = await getSqliteDatabaseSync();
      if (!SqliteDb) throw new Error('NODE_SQLITE_UNAVAILABLE');
      db = new SqliteDb(dbPath, { readOnly: true });
      const rows = db.prepare(`
        SELECT session_id, model_id, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, started_at, completed_at
        FROM model_usage
        WHERE status = 'completed' AND computed_total_tokens > 0
      `).all();
      for (const row of rows) {
        const modelId = String(row?.model_id || 'GLM-5.3-Flash').trim() || 'GLM-5.3-Flash';
        const sid = String(row?.session_id || 'default');
        const tsMs = Number(row?.completed_at || row?.started_at || dbStat.mtimeMs);

        // Verified against ~/.zcode/cli/db/db.sqlite raw_usage_json:
        // input_tokens ALREADY includes cache_read_input_tokens + cache_creation_input_tokens.
        const inputTokens = Math.max(0, Number(row?.input_tokens || 0));
        const cachedInputTokens = Math.max(0, Number(row?.cache_read_input_tokens || 0));
        const cacheWriteTokens = Math.max(0, Number(row?.cache_creation_input_tokens || 0));
        const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens - cacheWriteTokens);
        const outputTokens = Math.max(0, Number(row?.output_tokens || 0));
        const reasoningOutputTokens = Math.max(0, Number(row?.reasoning_tokens || 0));
        const totalTokens = inputTokens + outputTokens;
        if (totalTokens <= 0) continue;

        seenSessions.add(sid);
        const aggKey = `${sid}::${modelId}`;
        const cur = sessionModelAgg.get(aggKey) || {
          modelId,
          tsMs: Number.isFinite(tsMs) ? tsMs : dbStat.mtimeMs,
          inputTokens: 0,
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
        };
        if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
        cur.inputTokens += inputTokens;
        cur.uncachedInputTokens += uncachedInputTokens;
        cur.cachedInputTokens += cachedInputTokens;
        cur.cacheWriteTokens += cacheWriteTokens;
        cur.outputTokens += outputTokens;
        cur.reasoningOutputTokens += reasoningOutputTokens;
        cur.totalTokens += totalTokens;
        sessionModelAgg.set(aggKey, cur);
      }
      sessionCount = seenSessions.size;
      for (const agg of sessionModelAgg.values()) {
        records.push({
          providerId: 'zcode',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: 1000000,
          usage: {
            inputTokens: agg.inputTokens,
            uncachedInputTokens: agg.uncachedInputTokens,
            cachedInputTokens: agg.cachedInputTokens,
            cacheWriteTokens: agg.cacheWriteTokens,
            outputTokens: agg.outputTokens,
            reasoningOutputTokens: agg.reasoningOutputTokens,
            totalTokens: agg.totalTokens,
            recordedCostUsd: 0,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: sigMtime, size: sigSize, records, sessionCount });
    } catch {
      records = [];
      sessionCount = 0;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  return {
    providerId: 'zcode',
    source: records.length > 0 ? 'zcode_cli_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: false,
    records,
    nowMs,
    todayStartMs,
  };
}

export async function collectKiroTelemetry({ kiroHome = '', nowMs = Date.now(), todayStartMs, maxFiles = MAX_SESSION_FILES } = {}) {
  const baseHome = kiroHome || path.join(os.homedir(), '.kiro');
  const sessionsRoot = path.join(baseHome, 'sessions');
  const { files: allJsonl, totalFilesFound, partial } = await listJsonlFilesSorted(sessionsRoot, maxFiles * 2);
  const files = allJsonl.filter((f) => path.basename(f.path).toLowerCase() === 'messages.jsonl').slice(0, maxFiles);

  const records = [];
  let totalCredits = 0;

  for (const fileInfo of files) {
    const cacheKey = `kiro:${fileInfo.path}`;
    const cached = parsedFileCache.get(cacheKey);
    let fileRecords;
    let fileCredits = 0;

    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.size === fileInfo.size) {
      fileRecords = cached.fileRecords;
      fileCredits = cached.fileCredits || 0;
    } else {
      const sessionMetaPath = path.join(path.dirname(fileInfo.path), 'session.json');
      let sessionModel = 'auto';
      let sessionTsMs = fileInfo.mtimeMs;
      try {
        const metaRaw = await fs.readFile(sessionMetaPath, 'utf8');
        const meta = JSON.parse(metaRaw);
        if (meta?.modelId) sessionModel = String(meta.modelId).trim() || 'auto';
        const parsedMetaTs = Date.parse(meta?.lastModifiedAt || meta?.createdAt || '');
        if (Number.isFinite(parsedMetaTs)) sessionTsMs = parsedMetaTs;
      } catch {}

      const seenTurns = new Map();
      try {
        await readJsonlLinesStreaming(fileInfo.path, (line, lineIdx) => {
          if (!line || line[0] !== '{' || !line.includes('usage_summary')) return;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            return;
          }
          const payload = obj?.payload;
          if (!payload || payload.type !== 'usage_summary') return;
          const turnKey = String(payload.executionId || payload.turnId || obj.id || `line-${lineIdx}`);
          const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : sessionTsMs;
          let credits = 0;
          for (const turn of Array.isArray(payload.promptTurnSummaries) ? payload.promptTurnSummaries : []) {
            if (!turn || typeof turn !== 'object') continue;
            const c = Number(turn.usage || 0);
            if (Number.isFinite(c) && c > 0) credits += c;
          }
          const reqCount = Array.isArray(payload.requestIds) ? payload.requestIds.length : 1;
          seenTurns.set(turnKey, {
            tsMs: Number.isFinite(tsMs) ? tsMs : sessionTsMs,
            credits,
            requestsCount: Math.max(1, reqCount),
          });
        });
      } catch {
        continue;
      }

      fileRecords = [];
      let sumCredits = 0;
      let sumReqs = 0;
      let maxTs = sessionTsMs;
      for (const item of seenTurns.values()) {
        sumCredits += item.credits;
        sumReqs += item.requestsCount;
        maxTs = Math.max(maxTs, item.tsMs);
      }
      fileCredits = Math.round(sumCredits * 10000) / 10000;
      if (fileCredits > 0 || sumReqs > 0) {
        fileRecords.push({
          providerId: 'kiro',
          modelId: sessionModel,
          tsMs: maxTs,
          contextWindow: 200000,
          usage: {
            inputTokens: 0,
            uncachedInputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: 0,
            recordedCostUsd: Math.round(fileCredits * 0.04 * 10000) / 10000,
            credits: fileCredits,
            requestsCount: sumReqs,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: fileInfo.mtimeMs, size: fileInfo.size, fileRecords, fileCredits });
    }
    if (fileRecords.length > 0) records.push(...fileRecords);
    totalCredits += fileCredits;
  }

  return {
    providerId: 'kiro',
    source: files.length > 0 ? 'kiro_sessions_jsonl' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound: Math.min(totalFilesFound, files.length) || files.length,
    partial,
    totalCredits: Math.round(totalCredits * 100) / 100,
    records,
    nowMs,
    todayStartMs,
  };
}

export async function collectMiniMaxCodeTelemetry({ minimaxHome = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = minimaxHome || path.join(os.homedir(), '.minimax');
  const dbPath = path.join(baseHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  let dbStat = null;
  try {
    dbStat = await fs.stat(dbPath);
  } catch {
    return {
      providerId: 'minimax-code',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      totalTurns: 0,
      records: [],
      nowMs,
      todayStartMs,
    };
  }

  let walStat = null;
  try {
    walStat = await fs.stat(`${dbPath}-wal`);
  } catch {}

  const cacheKey = `minimax-code:${dbPath}`;
  const cached = parsedFileCache.get(cacheKey);
  const sigMtime = `${dbStat.mtimeMs}:${walStat?.mtimeMs || 0}`;
  const sigSize = `${dbStat.size}:${walStat?.size || 0}`;
  let records;
  let sessionCount = 0;
  let totalTurns = 0;

  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    records = cached.records;
    sessionCount = cached.sessionCount;
    totalTurns = cached.totalTurns || 0;
  } else {
    records = [];
    const sessionModelAgg = new Map();
    const seenSessions = new Set();
    let db = null;
    try {
      const SqliteDb = await getSqliteDatabaseSync();
      if (!SqliteDb) throw new Error('NODE_SQLITE_UNAVAILABLE');
      db = new SqliteDb(dbPath, { readOnly: true });
      const rows = db.prepare(`
        SELECT session_id, model, ts,
               COALESCE(input_tokens, 0) AS input_tokens,
               COALESCE(output_tokens, 0) AS output_tokens,
               COALESCE(reasoning_tokens, 0) AS reasoning_tokens,
               COALESCE(cache_read_tokens, 0) AS cache_read_tokens,
               COALESCE(cache_write_tokens, 0) AS cache_write_tokens,
               COALESCE(cost_usd, 0) AS cost_usd
        FROM local_runtime_token_usage
        ORDER BY ts DESC
        LIMIT 20000
      `).all();
      const rowCapHit = rows.length >= 20000;
      totalTurns = rows.length;
      for (const row of rows) {
        const rawModel = String(row?.model || '').trim();
        const modelId = rawModel ? (rawModel.includes('/') ? rawModel : `minimax/${rawModel}`) : 'minimax/MiniMax-M3';
        const sid = String(row?.session_id || 'default');
        const tsMs = Number(row?.ts || dbStat.mtimeMs);

        // Verified against runtime-state.sqlite local_runtime_token_usage raw JSON:
        // input_tokens is uncached input; totalTokens = input + output + cacheRead + cacheWrite.
        const uncachedInputTokens = Math.max(0, Number(row?.input_tokens || 0));
        const cachedInputTokens = Math.max(0, Number(row?.cache_read_tokens || 0));
        const cacheWriteTokens = Math.max(0, Number(row?.cache_write_tokens || 0));
        const inputTokens = uncachedInputTokens + cachedInputTokens + cacheWriteTokens;
        const outputTokens = Math.max(0, Number(row?.output_tokens || 0));
        const reasoningOutputTokens = Math.max(0, Number(row?.reasoning_tokens || 0));
        const totalTokens = inputTokens + outputTokens;
        const recordedCostUsd = Math.max(0, Number(row?.cost_usd || 0));
        if (totalTokens <= 0) continue;

        seenSessions.add(sid);
        const aggKey = `${sid}::${modelId}`;
        const cur = sessionModelAgg.get(aggKey) || {
          modelId,
          tsMs: Number.isFinite(tsMs) ? tsMs : dbStat.mtimeMs,
          inputTokens: 0,
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
          recordedCostUsd: 0,
        };
        if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
        cur.inputTokens += inputTokens;
        cur.uncachedInputTokens += uncachedInputTokens;
        cur.cachedInputTokens += cachedInputTokens;
        cur.cacheWriteTokens += cacheWriteTokens;
        cur.outputTokens += outputTokens;
        cur.reasoningOutputTokens += reasoningOutputTokens;
        cur.totalTokens += totalTokens;
        cur.recordedCostUsd += recordedCostUsd;
        sessionModelAgg.set(aggKey, cur);
      }
      sessionCount = seenSessions.size;
      for (const agg of sessionModelAgg.values()) {
        records.push({
          providerId: 'minimax-code',
          modelId: agg.modelId,
          tsMs: agg.tsMs,
          contextWindow: /MiniMax-M4/i.test(agg.modelId) ? 400000 : 512000,
          usage: {
            inputTokens: agg.inputTokens,
            uncachedInputTokens: agg.uncachedInputTokens,
            cachedInputTokens: agg.cachedInputTokens,
            cacheWriteTokens: agg.cacheWriteTokens,
            outputTokens: agg.outputTokens,
            reasoningOutputTokens: agg.reasoningOutputTokens,
            totalTokens: agg.totalTokens,
            recordedCostUsd: Math.round(agg.recordedCostUsd * 10000) / 10000,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: sigMtime, size: sigSize, records, sessionCount, totalTurns, partial: rowCapHit });
    } catch {
      records = [];
      sessionCount = 0;
      totalTurns = 0;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  return {
    providerId: 'minimax-code',
    source: records.length > 0 ? 'minimax_v2_sqlite' : 'no_local_sessions',
    scannedFiles: sessionCount,
    totalFilesFound: sessionCount,
    partial: Boolean(getCachedFileEntry(cacheKey)?.partial),
    totalTurns,
    records,
    nowMs,
    todayStartMs,
  };
}

export async function collectKimiTelemetry({ kimiHome = '', kimiDesktopAppData = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = kimiHome || path.join(os.homedir(), '.kimi-code');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const desktopRoot = kimiDesktopAppData || path.join(appDataRoot, 'kimi-desktop');

  const records = [];
  let cliSessions = 0;
  let desktopConversations = 0;
  let partial = false;

  // Source A: ~/.kimi-code/sessions/**/wire.jsonl
  const sessionsRoot = path.join(baseHome, 'sessions');
  const { files: allJsonl, partial: wirePartial } = await listJsonlFilesSorted(sessionsRoot, MAX_SESSION_FILES * 2);
  partial = wirePartial;
  const wireFiles = allJsonl.filter((f) => path.basename(f.path).toLowerCase() === 'wire.jsonl').slice(0, MAX_SESSION_FILES);
  cliSessions = wireFiles.length;

  for (const wf of wireFiles) {
    const cacheKey = `kimi_wire:${wf.path}`;
    const cached = parsedFileCache.get(cacheKey);
    if (cached && cached.mtimeMs === wf.mtimeMs && cached.size === wf.size) {
      records.push(...cached.fileRecords);
      continue;
    }
    const perModel = new Map();
    let lastModel = 'kimi-code/kimi-for-coding';
    try {
      await readJsonlLinesStreaming(wf.path, (line) => {
        if (!line || !line.startsWith('{')) return;
        let obj;
        try { obj = JSON.parse(line); } catch { return; }
        if (obj?.type === 'turn.ended' && Array.isArray(obj.modelSteps) && obj.modelSteps[0]?.model) {
          lastModel = String(obj.modelSteps[0].model).trim() || lastModel;
        }
        const tsMs = Number(obj?.time || wf.mtimeMs);
        if (obj?.type === 'token_counting.turn_recorded') {
          const u = obj?.usage || null;
          const inTok = Number(u?.input_tokens ?? obj?.tokens ?? 0);
          const cachedTok = Number(u?.cached_tokens ?? u?.cache_read_input_tokens ?? 0);
          const outTok = Number(u?.output_tokens ?? 0);
          const totTok = inTok + outTok;
          if (totTok <= 0) return;
          const mid = lastModel.includes('/') || /^k/i.test(lastModel) ? lastModel : `kimi-code/${lastModel}`;
          const cur = perModel.get(mid) || {
            providerId: 'kimi',
            modelId: mid,
            tsMs: Number.isFinite(tsMs) ? tsMs : wf.mtimeMs,
            contextWindow: /256|highspeed/i.test(mid) && !/k3\.1/i.test(mid) ? 262144 : 1048576,
            usage: {
              inputTokens: 0,
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 0,
              reasoningOutputTokens: 0,
              totalTokens: 0,
              recordedCostUsd: 0,
            },
          };
          if (Number.isFinite(tsMs)) cur.tsMs = Math.max(cur.tsMs, tsMs);
          cur.usage.inputTokens += inTok;
          cur.usage.cachedInputTokens += cachedTok;
          cur.usage.uncachedInputTokens += Math.max(0, inTok - cachedTok);
          cur.usage.outputTokens += outTok;
          cur.usage.totalTokens += totTok;
          perModel.set(mid, cur);
        }
      });
    } catch {
      continue;
    }
    const fileRecords = [...perModel.values()];
    setCachedFileEntry(cacheKey, { mtimeMs: wf.mtimeMs, size: wf.size, fileRecords });
    records.push(...fileRecords);
  }

  // Source B: %APPDATA%/kimi-desktop/kimi-agent/conversation-context-usage.json
  const ccuPath = path.join(desktopRoot, 'kimi-agent', 'conversation-context-usage.json');
  try {
    const st = await fs.stat(ccuPath);
    const cacheKey = `kimi_desktop:${ccuPath}`;
    const cached = parsedFileCache.get(cacheKey);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      desktopConversations = cached.desktopConversations;
      records.push(...cached.fileRecords);
    } else {
      const raw = JSON.parse(await fs.readFile(ccuPath, 'utf8'));
      const entries = Object.values(raw || {});
      const fileRecords = [];
      for (const e of entries) {
        const ctxTok = Math.max(0, Number(e?.contextTokens || 0));
        if (ctxTok <= 0) continue;
        desktopConversations += 1;
        const tsParsed = Date.parse(e?.updatedAt || '');
        fileRecords.push({
          providerId: 'kimi',
          modelId: String(e?.model || 'k3-agent').trim() || 'k3-agent',
          tsMs: Number.isFinite(tsParsed) ? tsParsed : st.mtimeMs,
          contextWindow: Number(e?.maxContextTokens || 262144) || 262144,
          usage: {
            inputTokens: ctxTok,
            uncachedInputTokens: ctxTok,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: ctxTok,
            recordedCostUsd: 0,
          },
        });
      }
      setCachedFileEntry(cacheKey, { mtimeMs: st.mtimeMs, size: st.size, desktopConversations, fileRecords });
      records.push(...fileRecords);
    }
  } catch {}

  const scannedFiles = cliSessions + (desktopConversations > 0 ? 1 : 0);
  return {
    providerId: 'kimi',
    source: records.length > 0 ? 'kimi_cli_and_desktop' : 'no_local_sessions',
    scannedFiles,
    totalFilesFound: scannedFiles,
    partial,
    cliSessions,
    desktopConversations,
    records,
    nowMs,
    todayStartMs,
  };
}

async function listUsageJsonFilesSorted(rootDir, maxFiles = MAX_SESSION_FILES) {
  const found = [];
  async function walk(dir, depth = 0) {
    if (depth > 4) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase() === 'usage.json') {
        try {
          const st = await fs.stat(fullPath);
          found.push({ path: fullPath, mtimeMs: st.mtimeMs, size: st.size });
        } catch {}
      }
    }
  }
  await walk(rootDir);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return {
    files: found.slice(0, maxFiles),
    totalFilesFound: found.length,
    partial: found.length > maxFiles,
  };
}

export async function collectGrokBotTelemetry({ grokHome = '', nowMs = Date.now(), todayStartMs } = {}) {
  const baseHome = grokHome || path.join(os.homedir(), '.grok');
  const sessionsRoot = path.join(baseHome, 'sessions');
  const { files, totalFilesFound, partial } = await listUsageJsonFilesSorted(sessionsRoot, MAX_SESSION_FILES);
  const records = [];

  for (const uf of files) {
    const cacheKey = `grok:${uf.path}`;
    const cached = parsedFileCache.get(cacheKey);
    if (cached && cached.mtimeMs === uf.mtimeMs && cached.size === uf.size) {
      records.push(...cached.fileRecords);
      continue;
    }
    const fileRecords = [];
    try {
      const j = JSON.parse(await fs.readFile(uf.path, 'utf8'));
      const sess = j?.session;
      if (sess) {
        const tsParsed = Date.parse(j?.updatedAt || '');
        const tsMs = Number.isFinite(tsParsed) ? tsParsed : uf.mtimeMs;
        const muEntries = sess.modelUsage && typeof sess.modelUsage === 'object'
          ? Object.entries(sess.modelUsage)
          : [[String(sess.primaryModelId || 'grok-4.7').trim() || 'grok-4.7', sess]];

        for (const [midRaw, mu] of muEntries) {
          const mid = String(midRaw || sess.primaryModelId || 'grok-4.7').trim() || 'grok-4.7';
          // Verified against ~/.grok/sessions/*/*/usage.json:
          // inputTokens ALREADY includes cachedReadTokens; costUsdTicks is in 1e-10 USD units.
          const inputTokens = Math.max(0, Number(mu?.inputTokens || 0));
          const cachedInputTokens = Math.max(0, Number(mu?.cachedReadTokens || 0));
          const cacheWriteTokens = Math.max(0, Number(mu?.cacheCreationTokens || 0));
          const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens - cacheWriteTokens);
          const outputTokens = Math.max(0, Number(mu?.outputTokens || 0));
          const reasoningOutputTokens = Math.max(0, Number(mu?.reasoningTokens || 0));
          const totalTokens = inputTokens + outputTokens;
          if (totalTokens <= 0) continue;
          const recordedCostUsd = Math.round((Number(mu?.costUsdTicks || 0) / 1e10) * 10000) / 10000;
          fileRecords.push({
            providerId: 'grok-bot',
            modelId: mid,
            tsMs,
            contextWindow: 256000,
            usage: {
              inputTokens,
              uncachedInputTokens,
              cachedInputTokens,
              cacheWriteTokens,
              outputTokens,
              reasoningOutputTokens,
              totalTokens,
              recordedCostUsd,
            },
          });
        }
      }
    } catch {
      continue;
    }
    setCachedFileEntry(cacheKey, { mtimeMs: uf.mtimeMs, size: uf.size, fileRecords });
    records.push(...fileRecords);
  }

  return {
    providerId: 'grok-bot',
    source: records.length > 0 ? 'grok_sessions_usage_json' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    records,
    nowMs,
    todayStartMs,
  };
}

function parseDshTimestampMs(raw, fallbackMs) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

/**
 * Collects session telemetry from ~/.dsh/sessions/<bucket>/<sessionId>/session.v4.jsonl.zstd via Node 24 built-in zstd decompression.
 * @param {object} options Optional dshHome directory, clock, and file cap.
 * @returns {Promise<object>} Normalized DeepSeek Harness telemetry summary and records.
 */
export async function collectDeepSeekHarnessTelemetry({
  dshHome = '',
  nowMs = Date.now(),
  todayStartMs,
  maxFiles = 350,
} = {}) {
  const baseHome = dshHome || path.join(os.homedir(), '.dsh');
  const dNow = new Date(nowMs);
  const resolvedTodayStartMs = Number.isFinite(todayStartMs)
    ? todayStartMs
    : new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate()).getTime();
  const empty = {
    providerId: 'deepseek-harness',
    source: 'no_local_sessions',
    scannedFiles: 0,
    totalFilesFound: 0,
    partial: false,
    totalTurns: 0,
    records: [],
    nowMs,
    todayStartMs: resolvedTodayStartMs,
  };
  const sessionsRoot = path.join(baseHome, 'sessions');
  const candidates = [];
  try {
    const projectDirs = await fs.readdir(sessionsRoot, { withFileTypes: true });
    for (const pdir of projectDirs) {
      if (!pdir.isDirectory()) continue;
      const pPath = path.join(sessionsRoot, pdir.name);
      let sessDirs = [];
      try {
        sessDirs = await fs.readdir(pPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sdir of sessDirs) {
        if (!sdir.isDirectory()) continue;
        const zPath = path.join(pPath, sdir.name, 'session.v4.jsonl.zstd');
        try {
          const st = await fs.stat(zPath);
          if (st.isFile() && st.size > 0 && st.size < 40 * 1024 * 1024) {
            candidates.push({ path: zPath, sessionId: sdir.name, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // Optional session file
        }
      }
    }
  } catch {
    return empty;
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const totalFilesFound = candidates.length;
  let partial = totalFilesFound > maxFiles;
  const files = candidates.slice(0, maxFiles);
  const records = [];
  let totalTurns = 0;

  for (const sf of files) {
    const cacheKey = `dsh-zstd::${sf.path}`;
    const cached = getCachedFileEntry(cacheKey);
    if (cached && cached.mtimeMs === sf.mtimeMs && cached.size === sf.size) {
      records.push(...cached.fileRecords);
      totalTurns += cached.fileTurns || 0;
      continue;
    }

    const fileRecords = [];
    let fileTurns = 0;
    try {
      if (typeof zlib.zstdDecompressSync !== 'function') {
        partial = true;
        break;
      }
      const compressed = await fs.readFile(sf.path);
      const text = zlib.zstdDecompressSync(compressed, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');
      let activeModel = 'deepseek-flash';
      let contextWindow = 1048576;
      const byModel = new Map();

      for (const line of text.split(/\r?\n/)) {
        if (!line || line.charCodeAt(0) !== 123) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj?.type === 'request/header') {
          const cfg = obj?.data?.header?.config;
          if (cfg?.model) activeModel = String(cfg.model).trim() || activeModel;
          continue;
        }
        if (obj?.type === 'assistant/message' && obj?.data?.usage && typeof obj.data.usage === 'object') {
          const u = obj.data.usage;
          const uncached = Math.max(0, Number(u.inputTokens || 0));
          const cacheRead = Math.max(0, Number(u.cacheReadTokens || 0));
          const cacheWrite = Math.max(0, Number(u.cacheWriteTokens || 0));
          const output = Math.max(0, Number(u.outputTokens || 0));
          const inputTokens = uncached + cacheRead + cacheWrite;
          const totalTokens = Math.max(Number(u.totalTokens || 0), inputTokens + output);
          if (totalTokens <= 0) continue;

          fileTurns += 1;
          const tsMs = parseDshTimestampMs(obj.time ?? obj.ts ?? obj.timestamp, sf.mtimeMs);
          let agg = byModel.get(activeModel);
          if (!agg) {
            agg = {
              providerId: 'deepseek-harness',
              modelId: activeModel,
              sessionId: sf.sessionId,
              tsMs,
              contextWindow,
              usage: {
                inputTokens: 0,
                uncachedInputTokens: 0,
                cachedInputTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 0,
                reasoningOutputTokens: 0,
                totalTokens: 0,
              },
            };
            byModel.set(activeModel, agg);
          }
          agg.tsMs = Math.max(agg.tsMs, tsMs);
          agg.usage.inputTokens += inputTokens;
          agg.usage.uncachedInputTokens += uncached;
          agg.usage.cachedInputTokens += cacheRead;
          agg.usage.cacheWriteTokens += cacheWrite;
          agg.usage.outputTokens += output;
          agg.usage.totalTokens += totalTokens;
        }
      }

      for (const rec of byModel.values()) {
        if (rec.usage.totalTokens > 0) fileRecords.push(rec);
      }
    } catch {
      // Skip unreadable or truncated session file without poisoning cache
      continue;
    }

    setCachedFileEntry(cacheKey, { mtimeMs: sf.mtimeMs, size: sf.size, fileRecords, fileTurns });
    records.push(...fileRecords);
    totalTurns += fileTurns;
  }

  return {
    providerId: 'deepseek-harness',
    source: records.length > 0 ? 'dsh_sessions_zstd' : 'no_local_sessions',
    scannedFiles: files.length,
    totalFilesFound,
    partial,
    totalTurns,
    records,
    nowMs,
    todayStartMs: resolvedTodayStartMs,
  };
}

/**
 * Collects session token usage and tracked AI code hashes from Cursor state.vscdb and ai-code-tracking.db.
 * @param {object} options Optional Cursor home/AppData overrides and clock.
 * @returns {Promise<object>} Normalized Cursor telemetry summary and records.
 */
export async function collectCursorTelemetry({
  cursorHome = '',
  cursorAppData = '',
  nowMs = Date.now(),
  todayStartMs,
} = {}) {
  const baseHome = cursorHome || path.join(os.homedir(), '.cursor');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const baseAppData = cursorAppData || path.join(appDataRoot, 'Cursor');
  const dNow = new Date(nowMs);
  const resolvedTodayStartMs = Number.isFinite(todayStartMs)
    ? todayStartMs
    : new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate()).getTime();

  let aiCodeHashes = 0;
  const aiDbPath = path.join(baseHome, 'ai-tracking', 'ai-code-tracking.db');
  try {
    const aiStat = await fs.stat(aiDbPath);
    const aiCacheKey = `cursor-ai-db::${aiDbPath}`;
    const aiCached = getCachedFileEntry(aiCacheKey);
    if (aiCached && aiCached.mtimeMs === aiStat.mtimeMs && aiCached.size === aiStat.size) {
      aiCodeHashes = aiCached.aiCodeHashes;
    } else {
      let aiDb;
      try {
        const SqliteDb = await getSqliteDatabaseSync();
        if (SqliteDb) {
          aiDb = new SqliteDb(aiDbPath, { open: true, readOnly: true });
          aiCodeHashes = Number(aiDb.prepare('SELECT count(*) as c FROM ai_code_hashes').get()?.c || 0);
          setCachedFileEntry(aiCacheKey, { mtimeMs: aiStat.mtimeMs, size: aiStat.size, aiCodeHashes });
        }
      } finally {
        try { aiDb?.close(); } catch {}
      }
    }
  } catch {
    // Optional tracking db
  }

  const stateDbPath = path.join(baseAppData, 'User', 'globalStorage', 'state.vscdb');
  let st = null;
  try {
    st = await fs.stat(stateDbPath);
  } catch {
    return {
      providerId: 'cursor',
      source: 'no_local_sessions',
      scannedFiles: 0,
      totalFilesFound: 0,
      partial: false,
      aiCodeHashes,
      totalLinesAdded: 0,
      records: [],
      nowMs,
      todayStartMs: resolvedTodayStartMs,
    };
  }

  const walStat = await fs.stat(`${stateDbPath}-wal`).catch(() => null);
  const shmStat = await fs.stat(`${stateDbPath}-shm`).catch(() => null);
  const sigMtime = Math.max(st.mtimeMs, walStat?.mtimeMs || 0, shmStat?.mtimeMs || 0);
  const sigSize = st.size + (walStat?.size || 0) + (shmStat?.size || 0);

  const cacheKey = `cursor-vscdb::${stateDbPath}`;
  const cached = getCachedFileEntry(cacheKey);
  if (cached && cached.mtimeMs === sigMtime && cached.size === sigSize) {
    return {
      providerId: 'cursor',
      source: cached.records.length > 0 ? 'cursor_state_vscdb' : 'no_local_sessions',
      scannedFiles: cached.records.length,
      totalFilesFound: cached.totalFilesFound,
      partial: false,
      aiCodeHashes,
      totalLinesAdded: cached.totalLinesAdded,
      records: cached.records,
      nowMs,
      todayStartMs: resolvedTodayStartMs,
    };
  }

  const records = [];
  let totalFilesFound = 0;
  let totalLinesAdded = 0;
  let readError = '';
  let db;
  try {
    const SqliteDb = await getSqliteDatabaseSync();
    if (!SqliteDb) {
      readError = 'NODE_SQLITE_UNAVAILABLE';
    } else {
      db = new SqliteDb(stateDbPath, { open: true, readOnly: true });
      const composerMap = new Map();
      const composerRows = db.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'").all();
      totalFilesFound = composerRows.length;
      for (const row of composerRows) {
        const cid = String(row.key || '').slice('composerData:'.length);
        if (!cid) continue;
        try {
          const v = JSON.parse(String(row.value || '{}'));
          const tsMs = Number(v.lastUpdatedAt || v.createdAt || st.mtimeMs) || st.mtimeMs;
          totalLinesAdded += Math.max(0, Number(v.totalLinesAdded || 0));
          composerMap.set(cid, {
            modelId: String(v.modelConfig?.modelName || 'default').trim() || 'default',
            contextTokensUsed: Math.max(0, Number(v.contextTokensUsed || 0)),
            contextWindow: Math.max(0, Number(v.contextTokenLimit || 200000)) || 200000,
            tsMs,
          });
        } catch {
          // Ignore malformed composerData
        }
      }

      const bubbleAgg = new Map();
      const bubbleRows = db.prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'bubbleId:%' AND value LIKE '%tokenCount%'").all();
      for (const row of bubbleRows) {
        const parts = String(row.key || '').split(':');
        const cid = parts[1] || '';
        if (!cid) continue;
        try {
          const v = JSON.parse(String(row.value || '{}'));
          const inTok = Math.max(0, Number(v.tokenCount?.inputTokens || 0));
          const outTok = Math.max(0, Number(v.tokenCount?.outputTokens || 0));
          if (inTok <= 0 && outTok <= 0) continue;
          const tsMs = Number(v.timingInfo?.clientEndTime || v.createdAt || composerMap.get(cid)?.tsMs || st.mtimeMs) || st.mtimeMs;
          const bModel = String(v.modelInfo?.modelName || '').trim();
          let entry = bubbleAgg.get(cid);
          if (!entry) {
            entry = { inputTokens: 0, outputTokens: 0, tsMs, modelId: bModel };
            bubbleAgg.set(cid, entry);
          }
          entry.inputTokens += inTok;
          entry.outputTokens += outTok;
          entry.tsMs = Math.max(entry.tsMs, tsMs);
          if (bModel && !entry.modelId) entry.modelId = bModel;
        } catch {
          // Ignore malformed bubbleId
        }
      }

      for (const [cid, b] of bubbleAgg.entries()) {
        const meta = composerMap.get(cid);
        const totalTokens = b.inputTokens + b.outputTokens;
        if (totalTokens <= 0) continue;
        records.push({
          providerId: 'cursor',
          modelId: b.modelId || meta?.modelId || 'default',
          sessionId: cid,
          tsMs: b.tsMs,
          contextWindow: meta?.contextWindow || 200000,
          usage: {
            inputTokens: b.inputTokens,
            uncachedInputTokens: b.inputTokens,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: b.outputTokens,
            reasoningOutputTokens: 0,
            totalTokens,
          },
        });
      }

      for (const [cid, meta] of composerMap.entries()) {
        if (bubbleAgg.has(cid) || meta.contextTokensUsed <= 0) continue;
        records.push({
          providerId: 'cursor',
          modelId: meta.modelId,
          sessionId: cid,
          tsMs: meta.tsMs,
          contextWindow: meta.contextWindow,
          usage: {
            inputTokens: meta.contextTokensUsed,
            uncachedInputTokens: meta.contextTokensUsed,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: meta.contextTokensUsed,
          },
        });
      }
    }
  } catch (err) {
    readError = err?.message || 'SQLITE_READ_ERROR';
  } finally {
    try { db?.close(); } catch {}
  }

  if (!readError) {
    setCachedFileEntry(cacheKey, {
      mtimeMs: sigMtime,
      size: sigSize,
      records,
      totalFilesFound,
      totalLinesAdded,
    });
  }

  return {
    providerId: 'cursor',
    source: records.length > 0 ? 'cursor_state_vscdb' : (readError ? 'sqlite_read_error' : 'no_local_sessions'),
    scannedFiles: records.length,
    totalFilesFound,
    partial: Boolean(readError),
    ...(readError ? { error: readError } : {}),
    aiCodeHashes,
    totalLinesAdded,
    records,
    nowMs,
    todayStartMs: resolvedTodayStartMs,
  };
}

/**
 * Collects full multi-provider telemetry: tokens across 4 time windows (today, week 7d, month 30d, allTime),
 * live quotas / rate limits / reset windows, context limits, and reference/custom cost calculations.
 */
export async function collectAllTelemetry({
  store,
  adapters,
  controlConfig,
  codexHome = '',
  claudeHome = '',
  codebuddyHome = '',
  mimocodeDataDir = '',
  qoderHome = '',
  copilotHome = '',
  zcodeHome = '',
  kiroHome = '',
  minimaxHome = '',
  kimiHome = '',
  kimiDesktopAppData = '',
  grokHome = '',
  dshHome = '',
  cursorHome = '',
  cursorAppData = '',
  nowMs = Date.now(),
} = {}) {
  const d = new Date(nowMs);
  const todayStartMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const pricingCatalog = store ? await store.readPricingCatalog() : { currency: 'USD', rates: {} };
  const customPricing = controlConfig?.customPricing || {};
  const wbHomeArg = codebuddyHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.codebuddy') : '');
  const mimoDirArg = mimocodeDataDir || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.local', 'share', 'mimocode') : '');
  const qoderHomeArg = qoderHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.qoder') : '');
  const copilotHomeArg = copilotHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.copilot') : '');
  const zcodeHomeArg = zcodeHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.zcode') : '');
  const kiroHomeArg = kiroHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.kiro') : '');
  const minimaxHomeArg = minimaxHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.minimax') : '');
  const kimiHomeArg = kimiHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.kimi-code') : '');
  const kimiDesktopArg = kimiDesktopAppData || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), 'kimi-desktop') : '');
  const grokHomeArg = grokHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.grok') : '');
  const dshHomeArg = dshHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.dsh') : '');
  const cursorHomeArg = cursorHome || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), '.cursor') : '');
  const cursorAppDataArg = cursorAppData || ((codexHome || claudeHome) ? path.join(path.dirname(codexHome || claudeHome), 'Cursor') : '');

  const [codexRaw, claudeRaw, workbuddyRaw, mimoRaw, qoderRaw, copilotRaw, zcodeRaw, kiroRaw, minimaxRaw, kimiRaw, grokRaw, dshRaw, cursorRaw, orchestratorRuns] = await Promise.all([
    collectCodexTelemetry({ codexHome, nowMs, todayStartMs }),
    collectClaudeTelemetry({ claudeHome, nowMs, todayStartMs }),
    collectWorkBuddyTelemetry({ codebuddyHome: wbHomeArg, nowMs, todayStartMs }),
    collectXiaomiMimoTelemetry({ mimocodeDataDir: mimoDirArg, nowMs, todayStartMs }),
    collectQoderTelemetry({ qoderHome: qoderHomeArg, nowMs, todayStartMs }),
    collectGitHubCopilotTelemetry({ copilotHome: copilotHomeArg, nowMs, todayStartMs }),
    collectZCodeTelemetry({ zcodeHome: zcodeHomeArg, nowMs, todayStartMs }),
    collectKiroTelemetry({ kiroHome: kiroHomeArg, nowMs, todayStartMs }),
    collectMiniMaxCodeTelemetry({ minimaxHome: minimaxHomeArg, nowMs, todayStartMs }),
    collectKimiTelemetry({ kimiHome: kimiHomeArg, kimiDesktopAppData: kimiDesktopArg, nowMs, todayStartMs }),
    collectGrokBotTelemetry({ grokHome: grokHomeArg, nowMs, todayStartMs }),
    collectDeepSeekHarnessTelemetry({ dshHome: dshHomeArg, nowMs, todayStartMs }),
    collectCursorTelemetry({ cursorHome: cursorHomeArg, cursorAppData: cursorAppDataArg, nowMs, todayStartMs }),
    store ? store.readTelemetry(200) : Promise.resolve([]),
  ]);

  const totals = createWindowedStats();
  const byProvider = {};
  const modelMap = new Map();
  const seenProviderModelSpec = new Map();

  // Pre-seed provider entries from all discovered adapters
  for (const [pid, adapter] of Object.entries(adapters?.all || {})) {
    byProvider[pid] = {
      providerId: pid,
      displayName: adapter.displayName,
      vendor: adapter.vendor,
      group: adapter.group,
      authStatus: adapter.authStatus,
      source: pid === 'antigravity' ? adapter.source : 'no_local_telemetry',
      telemetryAvailable: pid === 'antigravity' ? Boolean(adapter.planStatus || (adapter.models || []).some((m) => m.quotaInfo)) : false,
      windows: createWindowedStats(),
      quota: null,
      orchestratorRuns: 0,
    };
    for (const m of adapter.models || []) {
      if (!m.id) continue;
      seenProviderModelSpec.set(`${pid}::${m.id}`, m);
    }
  }

  // Attach Antigravity live/cached quotaInfo + planStatus
  const agAdapter = adapters?.all?.antigravity;
  if (agAdapter && byProvider.antigravity) {
    const quotaModels = (agAdapter.models || [])
      .filter((m) => m.id && m.quotaInfo)
      .map((m) => ({
        id: m.id,
        label: m.label,
        remainingPercent: m.quotaInfo.remainingPercent,
        resetTime: m.quotaInfo.resetTime,
        supportsImages: Boolean(m.supportsImages),
      }));
    const lowestQuotaPercent = quotaModels.length > 0
      ? Math.min(...quotaModels.map((m) => m.remainingPercent))
      : null;
    byProvider.antigravity.quota = {
      planStatus: agAdapter.planStatus || null,
      modelsWithQuota: quotaModels,
      lowestQuotaPercent,
      source: agAdapter.source,
    };
  }

  // Attach Codex live rate_limits
  if (byProvider.codex) {
    byProvider.codex.source = codexRaw.source;
    byProvider.codex.scannedFiles = codexRaw.scannedFiles;
    byProvider.codex.totalFilesFound = codexRaw.totalFilesFound;
    byProvider.codex.partial = codexRaw.partial;
    byProvider.codex.telemetryAvailable = codexRaw.records.length > 0 || Boolean(codexRaw.rateLimits);
    byProvider.codex.quota = codexRaw.rateLimits;
  }

  if (byProvider.claude) {
    byProvider.claude.source = claudeRaw.source;
    byProvider.claude.scannedFiles = claudeRaw.scannedFiles;
    byProvider.claude.totalFilesFound = claudeRaw.totalFilesFound;
    byProvider.claude.partial = claudeRaw.partial;
    byProvider.claude.telemetryAvailable = claudeRaw.records.length > 0;
  }

  if (byProvider['workbuddy-ai']) {
    byProvider['workbuddy-ai'].source = workbuddyRaw.source;
    byProvider['workbuddy-ai'].scannedFiles = workbuddyRaw.scannedFiles;
    byProvider['workbuddy-ai'].totalFilesFound = workbuddyRaw.totalFilesFound;
    byProvider['workbuddy-ai'].partial = workbuddyRaw.partial;
    byProvider['workbuddy-ai'].telemetryAvailable = workbuddyRaw.records.length > 0;
  }

  if (byProvider['xiaomi-mimo']) {
    byProvider['xiaomi-mimo'].source = mimoRaw.source;
    byProvider['xiaomi-mimo'].scannedFiles = mimoRaw.scannedFiles;
    byProvider['xiaomi-mimo'].totalFilesFound = mimoRaw.totalFilesFound;
    byProvider['xiaomi-mimo'].partial = mimoRaw.partial;
    byProvider['xiaomi-mimo'].telemetryAvailable = mimoRaw.records.length > 0;
  }

  if (byProvider.qoder) {
    byProvider.qoder.source = qoderRaw.source;
    byProvider.qoder.scannedFiles = qoderRaw.scannedFiles;
    byProvider.qoder.totalFilesFound = qoderRaw.totalFilesFound;
    byProvider.qoder.partial = qoderRaw.partial;
    byProvider.qoder.telemetryAvailable = qoderRaw.records.length > 0;
  }

  if (byProvider['github-copilot']) {
    byProvider['github-copilot'].source = copilotRaw.source;
    byProvider['github-copilot'].scannedFiles = copilotRaw.scannedFiles;
    byProvider['github-copilot'].totalFilesFound = copilotRaw.totalFilesFound;
    byProvider['github-copilot'].partial = copilotRaw.partial;
    byProvider['github-copilot'].quota = adapters?.all?.['github-copilot']?.quota || null;
    byProvider['github-copilot'].telemetryAvailable = copilotRaw.records.length > 0 || Boolean(byProvider['github-copilot'].quota);
  }

  if (byProvider.zcode) {
    byProvider.zcode.source = zcodeRaw.source;
    byProvider.zcode.scannedFiles = zcodeRaw.scannedFiles;
    byProvider.zcode.totalFilesFound = zcodeRaw.totalFilesFound;
    byProvider.zcode.partial = zcodeRaw.partial;
    byProvider.zcode.quota = adapters?.all?.zcode?.quota || null;
    byProvider.zcode.telemetryAvailable = zcodeRaw.records.length > 0 || Boolean(byProvider.zcode.quota);
  }

  if (byProvider.kiro) {
    byProvider.kiro.source = kiroRaw.source;
    byProvider.kiro.scannedFiles = kiroRaw.scannedFiles;
    byProvider.kiro.totalFilesFound = kiroRaw.totalFilesFound;
    byProvider.kiro.partial = kiroRaw.partial;
    byProvider.kiro.totalCredits = kiroRaw.totalCredits;
    byProvider.kiro.quota = adapters?.all?.kiro?.quota || null;
    byProvider.kiro.telemetryAvailable = kiroRaw.records.length > 0 || Boolean(byProvider.kiro.quota);
  }

  if (byProvider['minimax-code']) {
    byProvider['minimax-code'].source = minimaxRaw.source;
    byProvider['minimax-code'].scannedFiles = minimaxRaw.scannedFiles;
    byProvider['minimax-code'].totalFilesFound = minimaxRaw.totalFilesFound;
    byProvider['minimax-code'].partial = minimaxRaw.partial;
    byProvider['minimax-code'].totalTurns = minimaxRaw.totalTurns || 0;
    byProvider['minimax-code'].quota = adapters?.all?.['minimax-code']?.quota || null;
    byProvider['minimax-code'].telemetryAvailable = minimaxRaw.records.length > 0 || Boolean(byProvider['minimax-code'].quota);
  }

  if (byProvider.kimi) {
    byProvider.kimi.source = kimiRaw.source;
    byProvider.kimi.scannedFiles = kimiRaw.scannedFiles;
    byProvider.kimi.totalFilesFound = kimiRaw.totalFilesFound;
    byProvider.kimi.partial = kimiRaw.partial;
    byProvider.kimi.cliSessions = kimiRaw.cliSessions || 0;
    byProvider.kimi.desktopConversations = kimiRaw.desktopConversations || 0;
    byProvider.kimi.quota = adapters?.all?.kimi?.quota || null;
    byProvider.kimi.telemetryAvailable = kimiRaw.records.length > 0 || Boolean(byProvider.kimi.quota);
  }

  if (byProvider['grok-bot']) {
    byProvider['grok-bot'].source = grokRaw.source;
    byProvider['grok-bot'].scannedFiles = grokRaw.scannedFiles;
    byProvider['grok-bot'].totalFilesFound = grokRaw.totalFilesFound;
    byProvider['grok-bot'].partial = grokRaw.partial;
    byProvider['grok-bot'].quota = adapters?.all?.['grok-bot']?.quota || null;
    byProvider['grok-bot'].telemetryAvailable = grokRaw.records.length > 0 || Boolean(byProvider['grok-bot'].quota);
  }

  if (byProvider['deepseek-harness']) {
    byProvider['deepseek-harness'].source = dshRaw.source;
    byProvider['deepseek-harness'].scannedFiles = dshRaw.scannedFiles;
    byProvider['deepseek-harness'].totalFilesFound = dshRaw.totalFilesFound;
    byProvider['deepseek-harness'].partial = dshRaw.partial;
    byProvider['deepseek-harness'].totalTurns = dshRaw.totalTurns || 0;
    byProvider['deepseek-harness'].quota = adapters?.all?.['deepseek-harness']?.quota || null;
    byProvider['deepseek-harness'].telemetryAvailable = dshRaw.records.length > 0 || Boolean(byProvider['deepseek-harness'].quota);
  }

  if (byProvider.cursor) {
    byProvider.cursor.source = cursorRaw.source;
    byProvider.cursor.scannedFiles = cursorRaw.scannedFiles;
    byProvider.cursor.totalFilesFound = cursorRaw.totalFilesFound;
    byProvider.cursor.partial = cursorRaw.partial;
    byProvider.cursor.aiCodeHashes = cursorRaw.aiCodeHashes || 0;
    byProvider.cursor.totalLinesAdded = cursorRaw.totalLinesAdded || 0;
    byProvider.cursor.quota = adapters?.all?.cursor?.quota || null;
    byProvider.cursor.telemetryAvailable = cursorRaw.records.length > 0 || Boolean(byProvider.cursor.quota);
  }

  // Aggregate orchestrator run counts per provider
  for (const ev of orchestratorRuns) {
    const aid = String(ev?.agentId || '');
    if (byProvider[aid]) {
      byProvider[aid].orchestratorRuns += 1;
    }
  }

  // Build 14-day daily time series for SVG chart
  const dailyMap = new Map();
  for (let offset = 13; offset >= 0; offset--) {
    const dayDate = new Date(todayStartMs - offset * DAY_MS);
    const yyyy = dayDate.getFullYear();
    const mm = String(dayDate.getMonth() + 1).padStart(2, '0');
    const dd = String(dayDate.getDate()).padStart(2, '0');
    const key = `${yyyy}-${mm}-${dd}`;
    dailyMap.set(key, {
      date: key,
      label: `${dd}.${mm}`,
      totalTokens: 0,
      uncachedTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      sessions: 0,
      estimatedApiCostUsd: 0,
      cacheSavingsUsd: 0,
      cacheHitPercent: 0,
    });
  }

  const allRecords = [...codexRaw.records, ...claudeRaw.records, ...workbuddyRaw.records, ...mimoRaw.records, ...qoderRaw.records, ...copilotRaw.records, ...zcodeRaw.records, ...kiroRaw.records, ...minimaxRaw.records, ...kimiRaw.records, ...grokRaw.records, ...dshRaw.records, ...cursorRaw.records];
  for (const rec of allRecords) {
    const pid = rec.providerId;
    const mid = rec.modelId || 'default';
    const rate = resolvePricingRate({
      providerId: pid,
      modelId: mid,
      pricingCatalog,
      customPricing,
    });
    const estCost = estimateCostUsd(rec.usage, rate);
    const cacheSaved = estimateCacheSavingsUsd(rec.usage, rate);

    addUsageToWindows(totals, rec.tsMs, nowMs, todayStartMs, rec.usage, estCost, cacheSaved, true);
    if (byProvider[pid]) {
      byProvider[pid].telemetryAvailable = true;
      addUsageToWindows(byProvider[pid].windows, rec.tsMs, nowMs, todayStartMs, rec.usage, estCost, cacheSaved, true);
    }

    const recDate = new Date(rec.tsMs);
    const dayKey = `${recDate.getFullYear()}-${String(recDate.getMonth() + 1).padStart(2, '0')}-${String(recDate.getDate()).padStart(2, '0')}`;
    const dayBucket = dailyMap.get(dayKey);
    if (dayBucket) {
      dayBucket.totalTokens += Number(rec.usage.totalTokens || 0);
      dayBucket.uncachedTokens += Number(rec.usage.uncachedInputTokens ?? 0);
      dayBucket.cachedTokens += Number(rec.usage.cachedInputTokens || 0);
      dayBucket.cacheWriteTokens += Number(rec.usage.cacheWriteTokens || 0);
      dayBucket.outputTokens += Number(rec.usage.outputTokens || 0);
      dayBucket.sessions += 1;
      dayBucket.estimatedApiCostUsd += estCost;
      dayBucket.cacheSavingsUsd += cacheSaved;
    }

    const key = `${pid}::${mid}`;
    const spec = seenProviderModelSpec.get(key) || {};
    let mEntry = modelMap.get(key);
    if (!mEntry) {
      mEntry = {
        providerId: pid,
        modelId: mid,
        displayName: spec.label || mid,
        contextWindow: rec.contextWindow || spec.contextWindow || null,
        maxContextWindow: spec.maxContextWindow || null,
        quotaInfo: spec.quotaInfo || null,
        rate,
        windows: createWindowedStats(),
      };
      modelMap.set(key, mEntry);
    }
    if (!mEntry.contextWindow && rec.contextWindow) {
      mEntry.contextWindow = rec.contextWindow;
    }
    addUsageToWindows(mEntry.windows, rec.tsMs, nowMs, todayStartMs, rec.usage, estCost, cacheSaved, true);
  }

  // Also include catalog models with live quota or specs even if 0 recorded tokens locally (Antigravity + visible Codex)
  for (const [pid, adapter] of Object.entries(adapters?.all || {})) {
    for (const m of adapter.models || []) {
      if (!m.id || m.visible === false) continue;
      if (!m.quotaInfo && !m.contextWindow) continue;
      const key = `${pid}::${m.id}`;
      if (!modelMap.has(key)) {
        const rate = resolvePricingRate({
          providerId: pid,
          modelId: m.id,
          pricingCatalog,
          customPricing,
        });
        modelMap.set(key, {
          providerId: pid,
          modelId: m.id,
          displayName: m.label || m.id,
          contextWindow: m.contextWindow || null,
          maxContextWindow: m.maxContextWindow || null,
          quotaInfo: m.quotaInfo || null,
          rate,
          windows: createWindowedStats(),
        });
      }
    }
  }

  for (const dayBucket of dailyMap.values()) {
    dayBucket.estimatedApiCostUsd = Math.round(dayBucket.estimatedApiCostUsd * 10000) / 10000;
    dayBucket.cacheSavingsUsd = Math.round(dayBucket.cacheSavingsUsd * 10000) / 10000;
    const dayDenom = dayBucket.uncachedTokens + dayBucket.cachedTokens + dayBucket.cacheWriteTokens;
    dayBucket.cacheHitPercent = dayDenom > 0 ? Math.round((dayBucket.cachedTokens / dayDenom) * 1000) / 10 : 0;
  }

  finalizeWindowed(totals);
  for (const p of Object.values(byProvider)) {
    finalizeWindowed(p.windows);
  }
  const modelsBreakdown = [...modelMap.values()]
    .map((m) => ({
      ...m,
      windows: finalizeWindowed(m.windows),
    }))
    .sort((a, b) => {
      if (b.windows.allTime.totalTokens !== a.windows.allTime.totalTokens) {
        return b.windows.allTime.totalTokens - a.windows.allTime.totalTokens;
      }
      return `${a.providerId}:${a.modelId}`.localeCompare(`${b.providerId}:${b.modelId}`);
    });

  return {
    collectedAtUtc: new Date(nowMs).toISOString(),
    currency: pricingCatalog?.currency || 'USD',
    partial: Boolean(
      codexRaw.partial ||
      claudeRaw.partial ||
      workbuddyRaw.partial ||
      mimoRaw.partial ||
      qoderRaw.partial ||
      copilotRaw.partial ||
      zcodeRaw.partial ||
      kiroRaw.partial ||
      minimaxRaw.partial ||
      kimiRaw.partial ||
      grokRaw.partial ||
      dshRaw.partial ||
      cursorRaw.partial
    ),
    totals,
    dailySeries: [...dailyMap.values()],
    byProvider,
    modelsBreakdown,
  };
}
