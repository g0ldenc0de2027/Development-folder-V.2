import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SESSION_FILES = 250;
const MAX_TELEMETRY_CACHE_ENTRIES = 600;
const parsedFileCache = new Map();

export function clearTelemetryFileCache() {
  parsedFileCache.clear();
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
  const denom = b.inputTokens + b.cachedInputTokens;
  b.cacheHitPercent = denom > 0 ? Math.round((b.cachedInputTokens / denom) * 1000) / 10 : 0;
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
  // In Codex JSONL: cached_input_tokens is a subset of input_tokens OR separate depending on provider;
  // guard nonCached >= 0 cleanly.
  const cached = Math.max(0, Number(usage.cachedInputTokens || 0));
  const rawInput = Math.max(0, Number(usage.inputTokens || 0));
  const nonCached = Math.max(0, rawInput >= cached ? rawInput - cached : rawInput);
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
  bucket.inputTokens += Number(usage.inputTokens || 0);
  bucket.cachedInputTokens += Number(usage.cachedInputTokens || 0);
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
  nowMs = Date.now(),
} = {}) {
  const d = new Date(nowMs);
  const todayStartMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const pricingCatalog = store ? await store.readPricingCatalog() : { currency: 'USD', rates: {} };
  const customPricing = controlConfig?.customPricing || {};

  const [codexRaw, claudeRaw, orchestratorRuns] = await Promise.all([
    collectCodexTelemetry({ codexHome, nowMs, todayStartMs }),
    collectClaudeTelemetry({ claudeHome, nowMs, todayStartMs }),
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
      cachedTokens: 0,
      outputTokens: 0,
      sessions: 0,
      estimatedApiCostUsd: 0,
      cacheSavingsUsd: 0,
    });
  }

  const allRecords = [...codexRaw.records, ...claudeRaw.records];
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
      dayBucket.cachedTokens += Number(rec.usage.cachedInputTokens || 0);
      dayBucket.outputTokens += Number(rec.usage.outputTokens || 0);
      dayBucket.sessions += 1;
      dayBucket.estimatedApiCostUsd = Math.round((dayBucket.estimatedApiCostUsd + estCost) * 10000) / 10000;
      dayBucket.cacheSavingsUsd = Math.round((dayBucket.cacheSavingsUsd + cacheSaved) * 10000) / 10000;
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
    partial: Boolean(codexRaw.partial || claudeRaw.partial),
    totals,
    dailySeries: [...dailyMap.values()],
    byProvider,
    modelsBreakdown,
  };
}
