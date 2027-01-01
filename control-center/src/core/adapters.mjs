import path from 'node:path';
import { deriveManifestFromProviderSpec } from './adapter-manifest.mjs';
import {
  appendCustomModels,
  isLoopbackAddress,
  probeCommandOnPath,
} from './adapters/shared.mjs';
import {
  clearPrimaryAdapterCaches,
  discoverAntigravityCatalog,
  discoverClaudeCatalog,
  discoverCodexCatalog,
  discoverWorkBuddyCatalog,
  discoverXiaomiMimoCatalog,
} from './adapters/primary-providers.mjs';
import {
  clearIdeAdapterCaches,
  discoverCursorCatalog,
  discoverGitHubCopilotCatalog,
  discoverKiroCatalog,
  discoverQoderCatalog,
  discoverZCodeCatalog,
} from './adapters/ide-providers.mjs';

const ADAPTERS_CACHE_TTL_MS = 60_000;
const adaptersCache = new Map();
const adaptersInFlight = new Map();

export function clearAllAdapterCaches() {
  adaptersCache.clear();
  adaptersInFlight.clear();
  clearPrimaryAdapterCaches();
  clearIdeAdapterCaches();
}

function hasTestOverrides(options = {}) {
  for (const [k, v] of Object.entries(options || {})) {
    if (k.endsWith('Override') && v !== '' && v !== null && v !== undefined) return true;
  }
  return false;
}

function buildAdaptersCacheKey(options = {}, controlConfig = null) {
  const dataDir = String(options?.store?.roots?.dataDir || '').toLowerCase();
  const customProviders = Array.isArray(controlConfig?.customProviders)
    ? controlConfig.customProviders.map((p) => `${p?.id || ''}:${p?.defaultCommand || ''}`).join(',')
    : '';
  const customModels = controlConfig?.customModels ? JSON.stringify(controlConfig.customModels) : '';
  return `${dataDir}|${customProviders}|${customModels}`;
}
import {
  discoverDeepSeekHarnessCatalog,
  discoverGrokBotCatalog,
  discoverKimiCatalog,
  discoverMiniMaxCodeCatalog,
} from './adapters/cli-providers.mjs';

export {
  discoverAntigravityCatalog,
  discoverClaudeCatalog,
  discoverCodexCatalog,
  discoverCursorCatalog,
  discoverDeepSeekHarnessCatalog,
  discoverGitHubCopilotCatalog,
  discoverGrokBotCatalog,
  discoverKimiCatalog,
  discoverKiroCatalog,
  discoverMiniMaxCodeCatalog,
  discoverQoderCatalog,
  discoverWorkBuddyCatalog,
  discoverXiaomiMimoCatalog,
  discoverZCodeCatalog,
  isLoopbackAddress,
};

async function probeDeclarativeProvider(spec, options = {}) {
  if (spec?.id === 'cursor' && spec.group !== 'custom') {
    return discoverCursorCatalog(spec, options);
  }
  if (spec?.id === 'deepseek-harness' && spec.group !== 'custom') {
    return discoverDeepSeekHarnessCatalog(spec, options);
  }
  if (spec?.id === 'grok-bot' && spec.group !== 'custom') {
    return discoverGrokBotCatalog(spec, options);
  }
  if (spec?.id === 'kimi' && spec.group !== 'custom') {
    return discoverKimiCatalog(spec, options);
  }
  if (spec?.id === 'minimax-code' && spec.group !== 'custom') {
    return discoverMiniMaxCodeCatalog(spec, options);
  }
  if (spec?.id === 'workbuddy-ai' && spec.group !== 'custom') {
    return discoverWorkBuddyCatalog(spec, options);
  }
  if (spec?.id === 'xiaomi-mimo' && spec.group !== 'custom') {
    return discoverXiaomiMimoCatalog(spec, options);
  }
  if (spec?.id === 'qoder' && spec.group !== 'custom') {
    return discoverQoderCatalog(spec, options);
  }
  if (spec?.id === 'github-copilot' && spec.group !== 'custom') {
    return discoverGitHubCopilotCatalog(spec, options);
  }
  if (spec?.id === 'zcode' && spec.group !== 'custom') {
    return discoverZCodeCatalog(spec, options);
  }
  if (spec?.id === 'kiro' && spec.group !== 'custom') {
    return discoverKiroCatalog(spec, options);
  }
  const hints = Array.isArray(spec.binaryHints) ? spec.binaryHints : [];
  let detectedBin = '';
  let detectedPath = '';
  for (const hint of hints) {
    const res = await probeCommandOnPath(hint);
    if (res.found) {
      detectedBin = hint;
      detectedPath = res.resolved;
      break;
    }
  }
  const installed = Boolean(detectedBin);
  const mode = spec.executionMode || 'relay_workbench';
  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['IDE', 'API', 'CLI'];
  const defaultChannel = spec.defaultChannel || (mode === 'cli_headless' ? 'CLI' : 'IDE');
  const apiEnvHints = Array.isArray(spec.apiEnvHints) ? spec.apiEnvHints : [];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(process.env[envName]));
  const authStatus = installed
    ? 'READY_CLI'
    : mode === 'relay_workbench'
      ? 'RELAY_WORKBENCH'
      : 'NOT_INSTALLED';

  const manifestCheck = deriveManifestFromProviderSpec(spec);
  const manifestOk = manifestCheck.ok;

  return {
    providerId: spec.id,
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: mode,
    manifest: manifestCheck.normalized,
    manifestValid: manifestOk,
    deprecated: Boolean(manifestCheck.normalized?.deprecation?.deprecated),
    replacedBy: manifestCheck.normalized?.deprecation?.replacedBy || '',
    supportedChannels,
    defaultChannel,
    leadWriteCapable: Boolean(spec.leadWriteCapable),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || spec.id,
    vendor: spec.vendor || 'custom',
    installed,
    liveOnline: manifestOk && installed,
    authReady: manifestOk && (installed || mode === 'relay_workbench'),
    authStatus: manifestOk ? authStatus : 'INVALID_MANIFEST',
    cliVersion: installed ? `${detectedBin} on PATH` : (mode === 'relay_workbench' ? 'IDE Relay' : 'not_on_path'),
    detectedBinary: detectedPath ? detectedBin : '',
    source: spec.group === 'custom' ? 'user_registered' : 'providers_catalog',
    defaultCommand: spec.defaultCommand || '',
    defaultArgs: Array.isArray(spec.defaultArgs) ? spec.defaultArgs : [],
    modelFlag: spec.modelFlag || '',
    effortFlag: spec.effortFlag || '',
    supportsEffort: Boolean(spec.supportsEffort),
    supportedEfforts: Array.isArray(spec.supportedEfforts) ? spec.supportedEfforts : [],
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    models: Array.isArray(spec.models) ? spec.models : [],
  };
}

async function discoverExtendedAndCustomProviders({
  store,
  controlConfig,
  workbuddyHomeOverride = '',
  workbuddyProgramsOverride = '',
  workbuddyAuthDirOverride = '',
  mimoAppDataOverride = '',
  mimoDataDirOverride = '',
  mimoBinOverride = '',
  mimoEnvOverride = null,
  qoderHomeOverride = '',
  qoderProgramsOverride = '',
  qoderBinOverride = '',
  qoderEnvOverride = null,
  qoderStatusOverride = null,
  copilotHomeOverride = '',
  copilotProgramsOverride = '',
  copilotBinOverride = '',
  copilotEnvOverride = null,
  copilotRpcOverride = null,
  zcodeHomeOverride = '',
  zcodeProgramsOverride = '',
  zcodeBinOverride = '',
  zcodeEnvOverride = null,
  zcodeNowMsOverride = null,
  kiroHomeOverride = '',
  kiroAppDataOverride = '',
  kiroProgramsOverride = '',
  kiroCliBinOverride = '',
  kiroAwsCacheOverride = '',
  kiroEnvOverride = null,
  kiroWhoamiOverride = null,
  kiroModelsOverride = null,
  minimaxHomeOverride = '',
  minimaxCodeDirOverride = '',
  minimaxProgramsOverride = '',
  minimaxCliBinOverride = '',
  minimaxEnvOverride = null,
  kimiHomeOverride = '',
  kimiDesktopAppDataOverride = '',
  kimiProgramsOverride = '',
  kimiBinOverride = '',
  kimiEnvOverride = null,
  kimiNowMsOverride = null,
  grokHomeOverride = '',
  grokBotDirOverride = '',
  grokDesktopAppDataOverride = '',
  grokProgramsOverride = '',
  grokBinOverride = '',
  grokEnvOverride = null,
  grokAuthOverride = null,
  dshHomeOverride = '',
  dshProgramsOverride = '',
  dshBinOverride = '',
  dshEnvOverride = null,
  dshAuthOverride = null,
  cursorHomeOverride = '',
  cursorAppDataOverride = '',
  cursorProgramsOverride = '',
  cursorAgentDirOverride = '',
  cursorBinOverride = '',
  cursorEnvOverride = null,
  cursorAuthOverride = null,
} = {}) {
  const catalog = store ? await store.readProvidersCatalog() : { providers: [] };
  const primarySet = new Set(['antigravity', 'codex', 'claude']);
  const catalogExtended = Array.isArray(catalog?.providers)
    ? catalog.providers.filter((p) => p?.id && !primarySet.has(p.id))
    : [];
  const customList = Array.isArray(controlConfig?.customProviders) ? controlConfig.customProviders : [];

  const combined = [...catalogExtended];
  const seenIds = new Set(combined.map((p) => p.id));
  for (const custom of customList) {
    if (!custom?.id || primarySet.has(custom.id) || seenIds.has(custom.id)) continue;
    seenIds.add(custom.id);
    combined.push({ ...custom, group: 'custom' });
  }

  const probed = await Promise.all(combined.map((spec) => probeDeclarativeProvider(spec, {
    workbuddyHomeOverride,
    workbuddyProgramsOverride,
    workbuddyAuthDirOverride,
    mimoAppDataOverride,
    mimoDataDirOverride,
    mimoBinOverride,
    mimoEnvOverride,
    qoderHomeOverride,
    qoderProgramsOverride,
    qoderBinOverride,
    qoderEnvOverride,
    qoderStatusOverride,
    copilotHomeOverride,
    copilotProgramsOverride,
    copilotBinOverride,
    copilotEnvOverride,
    copilotRpcOverride,
    zcodeHomeOverride,
    zcodeProgramsOverride,
    zcodeBinOverride,
    zcodeEnvOverride,
    zcodeNowMsOverride,
    kiroHomeOverride,
    kiroAppDataOverride,
    kiroProgramsOverride,
    kiroCliBinOverride,
    kiroAwsCacheOverride,
    kiroEnvOverride,
    kiroWhoamiOverride,
    kiroModelsOverride,
    minimaxHomeOverride,
    minimaxCodeDirOverride,
    minimaxProgramsOverride,
    minimaxCliBinOverride,
    minimaxEnvOverride,
    kimiHomeOverride,
    kimiDesktopAppDataOverride,
    kimiProgramsOverride,
    kimiBinOverride,
    kimiEnvOverride,
    kimiNowMsOverride,
    grokHomeOverride,
    grokBotDirOverride,
    grokDesktopAppDataOverride,
    grokProgramsOverride,
    grokBinOverride,
    grokEnvOverride,
    grokAuthOverride,
    dshHomeOverride,
    dshProgramsOverride,
    dshBinOverride,
    dshEnvOverride,
    dshAuthOverride,
    cursorHomeOverride,
    cursorAppDataOverride,
    cursorProgramsOverride,
    cursorAgentDirOverride,
    cursorBinOverride,
    cursorEnvOverride,
    cursorAuthOverride,
  })));
  const byId = {};
  for (const item of probed) {
    byId[item.providerId] = item;
  }
  return byId;
}

/**
 * Discovers live capabilities and available models across primary, extended, and custom AI/IDE providers.
 */
export async function discoverAllAdapters(options = {}) {
  const force = options?.forceRefresh === true;
  const bypassCache = force || hasTestOverrides(options);
  if (force) clearAllAdapterCaches();
  const controlConfig = options.controlConfig || (options.store ? await options.store.readControlConfig() : null);
  const cacheKey = bypassCache ? '' : buildAdaptersCacheKey(options, controlConfig);

  if (!bypassCache) {
    const cached = adaptersCache.get(cacheKey);
    if (cached && (Date.now() - cached.atMs) < ADAPTERS_CACHE_TTL_MS) {
      return cached.value;
    }
    const existingFlight = adaptersInFlight.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const run = (async () => {
    const customModelsMap = controlConfig?.customModels || {};

    const [antigravity, codex, claude, extended] = await Promise.all([
      discoverAntigravityCatalog(options),
      discoverCodexCatalog(options),
      discoverClaudeCatalog(options),
      discoverExtendedAndCustomProviders({ ...options, controlConfig }),
    ]);

    const primary = { antigravity, codex, claude };
    const all = { ...primary, ...extended };

    for (const [pid, adapter] of Object.entries(all)) {
      adapter.models = appendCustomModels(adapter.models || [], customModelsMap[pid] || [], adapter.supportedEfforts || []);
    }

    const result = {
      antigravity,
      codex,
      claude,
      primary,
      extended,
      all,
    };
    if (!bypassCache) {
      adaptersCache.set(cacheKey, { value: result, atMs: Date.now() });
    }
    return result;
  })();

  if (!bypassCache) {
    adaptersInFlight.set(cacheKey, run);
  }
  try {
    return await run;
  } finally {
    if (!bypassCache && adaptersInFlight.get(cacheKey) === run) {
      adaptersInFlight.delete(cacheKey);
    }
  }
}

/**
 * Hardware-style strict health evaluation: GREEN ONLY when enabled AND active channel + quota are ready.
 * Disabled or unhealthy AIs ALWAYS evaluate RED and are excluded from parallel dispatch.
 */
export function computeProviderHealth({
  adapter,
  agentConfig,
  scoreboardEntry = null,
  usageProvider = null,
  nowMs = Date.now(),
} = {}) {
  if (!agentConfig?.enabled) {
    return {
      light: 'RED',
      code: 'DISABLED_BY_USER',
      label: 'Выключен',
      reason: 'Тумблер переведён в Выкл — не участвует в запуске',
      dispatchEligible: false,
      channel: agentConfig?.channel || adapter?.defaultChannel || 'IDE',
    };
  }

  const channel = ['IDE', 'API', 'CLI'].includes(agentConfig?.channel)
    ? agentConfig.channel
    : (adapter?.defaultChannel || 'IDE');

  const cooldownIso = scoreboardEntry?.cooldownUntilUtc;
  if (cooldownIso) {
    const cdMs = Date.parse(cooldownIso);
    if (Number.isFinite(cdMs) && cdMs > nowMs) {
      return {
        light: 'RED',
        code: 'COOLDOWN_ACTIVE',
        label: 'Cooldown',
        reason: `Временная пауза (Cooldown) до ${cooldownIso}`,
        dispatchEligible: false,
        channel,
      };
    }
  }

  const agLow = usageProvider?.quota?.lowestQuotaPercent;
  const codexUsed = usageProvider?.quota?.primary?.usedPercent;
  if ((typeof agLow === 'number' && agLow <= 5) || (typeof codexUsed === 'number' && codexUsed >= 98)) {
    return {
      light: 'RED',
      code: 'QUOTA_EXHAUSTED',
      label: 'Квота исчерпана',
      reason: typeof agLow === 'number' ? `Остаток квоты ${agLow}%` : `Лимит использован на ${codexUsed}%`,
      dispatchEligible: false,
      channel,
    };
  }

  if (channel === 'CLI') {
    if (!adapter?.installed) {
      return {
        light: 'RED',
        code: 'NOT_INSTALLED',
        label: 'CLI не найден',
        reason: 'Исполняемый файл CLI не обнаружен на PATH — выберите IDE/API или установите CLI',
        dispatchEligible: false,
        channel,
      };
    }
    if (!adapter?.authReady) {
      return {
        light: 'RED',
        code: 'AUTH_REQUIRED',
        label: 'Нужен вход',
        reason: `Авторизация CLI не подтверждена (${adapter?.authStatus || 'AUTH_REQUIRED'})`,
        dispatchEligible: false,
        channel,
      };
    }
  } else if (channel === 'API') {
    const hasKey = Boolean(agentConfig?.apiConfigured) || Boolean(adapter?.apiKeyDetected);
    if (!hasKey) {
      const hint = Array.isArray(adapter?.apiEnvHints) && adapter.apiEnvHints.length > 0
        ? adapter.apiEnvHints.join(' / ')
        : 'API_KEY';
      return {
        light: 'RED',
        code: 'API_KEY_REQUIRED',
        label: 'Нет API-ключа',
        reason: `Задайте ${hint} или включите флаг API-ключа в карточке`,
        dispatchEligible: false,
        channel,
      };
    }
  } else if (adapter?.providerId === 'antigravity' && adapter?.liveOnline === false && adapter?.source === 'fallback_aliases_unsafe_ls_address') {
    return {
      light: 'RED',
      code: 'UNSAFE_LS_ADDRESS',
      label: 'Ошибка IDE',
      reason: 'Некорректный loopback-адрес Language Server IDE',
      dispatchEligible: false,
      channel,
    };
  }

  return {
    light: 'GREEN',
    code: 'READY',
    label: 'Готов к работе',
    reason: channel === 'CLI'
      ? `CLI активен (${adapter?.cliVersion || 'ready'})`
      : channel === 'API'
        ? 'API-канал подтверждён (ZDR / spend-cap)'
        : (adapter?.liveOnline ? 'IDE Live подключена' : 'IDE / Relay готов к работе'),
    dispatchEligible: true,
    channel,
  };
}
