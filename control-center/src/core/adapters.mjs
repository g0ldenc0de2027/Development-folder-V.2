import { discoverAntigravityCatalog } from './adapters/antigravity.mjs';
import { discoverClaudeCatalog } from './adapters/claude.mjs';
import { discoverCodexCatalog } from './adapters/codex.mjs';
import { discoverCursorCatalog } from './adapters/cursor.mjs';
import { discoverDeepSeekHarnessCatalog } from './adapters/deepseek-harness.mjs';
import { discoverGitHubCopilotCatalog } from './adapters/github-copilot.mjs';
import { discoverGrokBotCatalog } from './adapters/grok-bot.mjs';
import { discoverKimiCatalog } from './adapters/kimi.mjs';
import { discoverKiroCatalog } from './adapters/kiro.mjs';
import { discoverMiniMaxCodeCatalog } from './adapters/minimax-code.mjs';
import { discoverQoderCatalog } from './adapters/qoder.mjs';
import { discoverWorkBuddyCatalog } from './adapters/workbuddy.mjs';
import { discoverXiaomiMimoCatalog } from './adapters/xiaomi-mimo.mjs';
import { discoverZCodeCatalog } from './adapters/zcode.mjs';
import { probeCommandOnPath } from './adapters/probes.mjs';

export { discoverAntigravityCatalog, isLoopbackAddress } from './adapters/antigravity.mjs';
export { discoverClaudeCatalog } from './adapters/claude.mjs';
export { discoverCodexCatalog } from './adapters/codex.mjs';
export { discoverCursorCatalog } from './adapters/cursor.mjs';
export { discoverDeepSeekHarnessCatalog } from './adapters/deepseek-harness.mjs';
export { discoverGitHubCopilotCatalog } from './adapters/github-copilot.mjs';
export { discoverGrokBotCatalog } from './adapters/grok-bot.mjs';
export { discoverKimiCatalog } from './adapters/kimi.mjs';
export { discoverKiroCatalog } from './adapters/kiro.mjs';
export { discoverMiniMaxCodeCatalog } from './adapters/minimax-code.mjs';
export { discoverQoderCatalog } from './adapters/qoder.mjs';
export { discoverWorkBuddyCatalog } from './adapters/workbuddy.mjs';
export { discoverXiaomiMimoCatalog } from './adapters/xiaomi-mimo.mjs';
export { discoverZCodeCatalog } from './adapters/zcode.mjs';

function appendCustomModels(providerModels, customSlugs = [], defaultEfforts = []) {
  const result = [...providerModels];
  const seen = new Set(result.map((m) => m.id));
  for (const slug of customSlugs) {
    const clean = String(slug || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push({
      id: clean,
      label: `${clean} (Custom)`,
      visible: true,
      custom: true,
      supportedEfforts: defaultEfforts,
    });
  }
  return result;
}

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

  return {
    providerId: spec.id,
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: mode,
    supportedChannels,
    defaultChannel,
    leadWriteCapable: Boolean(spec.leadWriteCapable),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || spec.id,
    vendor: spec.vendor || 'custom',
    installed,
    liveOnline: installed,
    authReady: installed || mode === 'relay_workbench',
    authStatus,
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

export async function discoverExtendedAndCustomProviders({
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
  const controlConfig = options.controlConfig || (options.store ? await options.store.readControlConfig() : null);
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

  return {
    antigravity,
    codex,
    claude,
    primary,
    extended,
    all,
  };
}

export { computeProviderHealth } from './provider-health.mjs';
