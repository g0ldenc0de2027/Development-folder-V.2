import { collectClaudeTelemetry } from './telemetry/claude.mjs';
import { collectCodexTelemetry } from './telemetry/codex.mjs';
import { collectCursorTelemetry } from './telemetry/cursor.mjs';
import { collectDeepSeekHarnessTelemetry } from './telemetry/deepseek-harness.mjs';
import { collectGitHubCopilotTelemetry } from './telemetry/github-copilot.mjs';
import { collectGrokBotTelemetry } from './telemetry/grok-bot.mjs';
import { collectKimiTelemetry } from './telemetry/kimi.mjs';
import { collectKiroTelemetry } from './telemetry/kiro.mjs';
import { collectMiniMaxCodeTelemetry } from './telemetry/minimax-code.mjs';
import { collectQoderTelemetry } from './telemetry/qoder.mjs';
import { collectWorkBuddyTelemetry } from './telemetry/workbuddy.mjs';
import { collectXiaomiMimoTelemetry } from './telemetry/xiaomi-mimo.mjs';
import { collectZCodeTelemetry } from './telemetry/zcode.mjs';
import { estimateCacheSavingsUsd, estimateCostUsd, resolvePricingRate } from './telemetry-pricing.mjs';
import path from 'node:path';

export { clearTelemetryFileCache, listJsonlFilesSorted } from './telemetry/sources.mjs';
export { collectClaudeTelemetry } from './telemetry/claude.mjs';
export { collectCodexTelemetry } from './telemetry/codex.mjs';
export { collectCursorTelemetry } from './telemetry/cursor.mjs';
export { collectDeepSeekHarnessTelemetry } from './telemetry/deepseek-harness.mjs';
export { collectGitHubCopilotTelemetry } from './telemetry/github-copilot.mjs';
export { collectGrokBotTelemetry } from './telemetry/grok-bot.mjs';
export { collectKimiTelemetry } from './telemetry/kimi.mjs';
export { collectKiroTelemetry } from './telemetry/kiro.mjs';
export { collectMiniMaxCodeTelemetry } from './telemetry/minimax-code.mjs';
export { collectQoderTelemetry } from './telemetry/qoder.mjs';
export { collectWorkBuddyTelemetry } from './telemetry/workbuddy.mjs';
export { collectXiaomiMimoTelemetry } from './telemetry/xiaomi-mimo.mjs';
export { collectZCodeTelemetry } from './telemetry/zcode.mjs';
export { estimateCacheSavingsUsd, estimateCostUsd, resolvePricingRate } from './telemetry-pricing.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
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
