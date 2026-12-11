import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { execFileAsync, fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { hasNonEmptyCredentialValue, safeText } from './provider-utils.mjs';

const KIRO_CLI_CACHE = new Map();
const KIRO_CLI_CACHE_TTL_MS = 60 * 1000;

async function readKiroIdeUsageState(kiroAppData) {
  const dbPath = path.join(kiroAppData, 'User', 'globalStorage', 'state.vscdb');
  if (!(await fileExists(dbPath))) return null;
  let db = null;
  try {
    const sqliteMod = await import('node:sqlite');
    if (typeof sqliteMod?.DatabaseSync !== 'function') return null;
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("SELECT value FROM ItemTable WHERE key = 'kiro.kiroAgent'").get();
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value);
    const breakdown = parsed?.['kiro.resourceNotifications.usageState']?.usageBreakdowns?.[0] || null;
    return {
      breakdown,
      autonomyMode: safeText(parsed?.lastSelectedAutonomyMode),
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export async function discoverKiroCatalog(spec = {}, options = {}) {
  const {
    kiroHomeOverride = '',
    kiroAppDataOverride = '',
    kiroProgramsOverride = '',
    kiroCliBinOverride = '',
    kiroAwsCacheOverride = '',
    kiroEnvOverride = null,
    kiroWhoamiOverride = null,
    kiroModelsOverride = null,
    workbuddyHomeOverride = '',
    workbuddyProgramsOverride = '',
    mimoAppDataOverride = '',
    mimoDataDirOverride = '',
    mimoBinOverride = '',
    qoderHomeOverride = '',
    qoderProgramsOverride = '',
    qoderBinOverride = '',
    qoderStatusOverride = null,
    copilotHomeOverride = '',
    copilotProgramsOverride = '',
    copilotBinOverride = '',
    copilotRpcOverride = null,
    zcodeHomeOverride = '',
    zcodeProgramsOverride = '',
    zcodeBinOverride = '',
    zcodeNowMsOverride = null,
  } = options;

  const isolatedSandbox = Boolean(
    workbuddyHomeOverride
    || workbuddyProgramsOverride
    || mimoAppDataOverride
    || mimoDataDirOverride
    || mimoBinOverride
    || qoderHomeOverride
    || qoderProgramsOverride
    || qoderBinOverride
    || qoderStatusOverride
    || copilotHomeOverride
    || copilotProgramsOverride
    || copilotBinOverride
    || copilotRpcOverride
    || zcodeHomeOverride
    || zcodeProgramsOverride
    || zcodeBinOverride
    || zcodeNowMsOverride
    || options.minimaxHomeOverride
    || options.minimaxCodeDirOverride
    || options.minimaxProgramsOverride
    || options.minimaxCliBinOverride,
  ) && !kiroHomeOverride && !kiroAppDataOverride && !kiroProgramsOverride && !kiroCliBinOverride && !kiroAwsCacheOverride && !kiroWhoamiOverride;

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

  const kiroHome = kiroHomeOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_kiro_home__')
      : path.join(os.homedir(), '.kiro')
  );
  const kiroAppData = kiroAppDataOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_kiro_appdata__')
      : path.join(appDataRoot, 'Kiro')
  );
  const kiroPrograms = kiroProgramsOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_kiro_programs__')
      : path.join(localAppData, 'Programs', 'Kiro')
  );
  const awsCacheDir = kiroAwsCacheOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_aws_cache__')
      : path.join(os.homedir(), '.aws', 'sso', 'cache')
  );
  const envMap = kiroEnvOverride || (isolatedSandbox ? {} : process.env);
  const allowHostProbes = !isolatedSandbox && !kiroHomeOverride && !kiroAppDataOverride && !kiroProgramsOverride && !kiroCliBinOverride;

  const nativeCliExe = path.join(localAppData, 'Kiro-Cli', process.platform === 'win32' ? 'kiro-cli.exe' : 'kiro-cli');
  let detectedBin = '';
  let detectedPath = '';
  if (kiroCliBinOverride && await fileExists(kiroCliBinOverride)) {
    detectedBin = path.basename(kiroCliBinOverride);
    detectedPath = kiroCliBinOverride;
  } else if (allowHostProbes) {
    if (await fileExists(nativeCliExe)) {
      detectedBin = 'kiro-cli';
      detectedPath = nativeCliExe;
    } else {
      const pathProbe = await probeCommandOnPath('kiro-cli');
      if (pathProbe.found) {
        detectedBin = 'kiro-cli';
        detectedPath = pathProbe.resolved;
      }
    }
  }

  let cliSemver = '';
  if (detectedPath) {
    const verProbe = await runQuickVersion(detectedPath, ['--version'], 2500);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(verProbe.ok ? verProbe.versionText : '');
    if (vMatch) cliSemver = vMatch[0];
  }

  const idePkg = await readJsonSafe(path.join(kiroPrograms, 'resources', 'app', 'package.json'), null);
  const ideVersion = safeText(idePkg?.version);
  const ideExeExists = await fileExists(path.join(kiroPrograms, 'Kiro.exe'));
  const ideInstalled = Boolean(ideVersion || ideExeExists);

  // IDE OAuth token metadata ONLY (never expose secret values!)
  const authTok = await readJsonSafe(path.join(awsCacheDir, 'kiro-auth-token.json'), null);
  const ideLoggedIn = Boolean(authTok && (hasNonEmptyCredentialValue(authTok.refreshToken) || hasNonEmptyCredentialValue(authTok.accessToken)));
  const authProvider = safeText(authTok?.provider);
  const authMethod = safeText(authTok?.authMethod);

  // CLI whoami probe (never launches interactive login!)
  let cliLoggedIn = false;
  let cliWhoamiText = '';
  if (kiroWhoamiOverride && typeof kiroWhoamiOverride === 'object') {
    cliLoggedIn = Boolean(kiroWhoamiOverride.loggedIn);
    cliWhoamiText = safeText(kiroWhoamiOverride.identity);
  } else if (detectedPath && allowHostProbes) {
    const cacheKey = `whoami:${detectedPath}`;
    const cached = KIRO_CLI_CACHE.get(cacheKey);
    if (cached && (Date.now() - cached.tsMs) < KIRO_CLI_CACHE_TTL_MS) {
      cliLoggedIn = cached.loggedIn;
      cliWhoamiText = cached.identity;
    } else {
      const wProbe = await runQuickVersion(detectedPath, ['whoami'], 3000);
      const txt = safeText(wProbe.versionText);
      cliLoggedIn = Boolean(wProbe.ok && txt && !/not logged in/i.test(txt));
      cliWhoamiText = cliLoggedIn ? txt : '';
      KIRO_CLI_CACHE.set(cacheKey, { tsMs: Date.now(), loggedIn: cliLoggedIn, identity: cliWhoamiText });
    }
  }

  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0 ? spec.apiEnvHints : ['KIRO_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  const cliInstalled = Boolean(detectedPath);
  const installed = Boolean(cliInstalled || ideInstalled);
  const authReady = Boolean(cliInstalled && (cliLoggedIn || apiKeyDetected));
  const liveOnline = Boolean(authReady || (ideInstalled && ideLoggedIn));
  const authStatus = authReady
    ? 'READY_CLI'
    : (ideInstalled && ideLoggedIn)
      ? 'READY_IDE_DESKTOP'
      : installed
        ? 'AUTH_REQUIRED'
        : 'NOT_INSTALLED';

  let cliVersion = 'not_on_path';
  if (ideVersion && cliSemver) {
    cliVersion = `Kiro ${ideVersion} (CLI ${cliSemver})`;
  } else if (cliSemver) {
    cliVersion = `Kiro CLI ${cliSemver}`;
  } else if (ideVersion) {
    cliVersion = `Kiro IDE ${ideVersion}`;
  } else if (installed) {
    cliVersion = detectedBin || 'Kiro';
  }

  // Live credit quota from Kiro IDE globalStorage state.vscdb
  const ideUsage = await readKiroIdeUsageState(kiroAppData);
  const bd = ideUsage?.breakdown || null;
  let quota = null;
  let quotaInfo = null;
  if (bd && Number.isFinite(Number(bd.usageLimit))) {
    const usageLimit = Number(bd.usageLimit);
    const currentUsage = Number(bd.currentUsage || 0);
    const percentageUsed = Number.isFinite(Number(bd.percentageUsed))
      ? Number(bd.percentageUsed)
      : (usageLimit > 0 ? Math.round((currentUsage / usageLimit) * 10000) / 100 : 0);
    const remainingPercent = Math.max(0, Math.min(100, Math.round((100 - percentageUsed) * 10) / 10));
    const remainingCredits = Math.max(0, Math.round((usageLimit - currentUsage) * 100) / 100);
    const resetDate = safeText(bd.resetDate) || null;
    const planTier = usageLimit <= 50 ? `Kiro Free (${usageLimit} Credits)` : `Kiro Pro (${usageLimit} Credits)`;
    quota = {
      planTier,
      isFreePlan: usageLimit <= 50,
      lowestQuotaPercent: remainingPercent,
      resetTime: resetDate,
      currentUsage,
      usageLimit,
      remainingCredits,
      percentageUsed,
      overageRate: Number(bd.overageRate || 0.04),
      source: 'kiro_ide_vscdb',
    };
    quotaInfo = { remainingPercent, resetTime: resetDate };
  }

  // Models list (live from kiro-cli --list-models ONLY when CLI logged in, else curated Kiro 1.6/3.9 catalog)
  let rawLiveModels = Array.isArray(kiroModelsOverride) ? kiroModelsOverride : [];
  if (rawLiveModels.length === 0 && cliLoggedIn && detectedPath && allowHostProbes) {
    try {
      const { stdout } = await execFileAsync(detectedPath, ['chat', '--list-models', '--format', 'json'], {
        timeout: 4500,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout || '{}');
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.models) ? parsed.models : []);
      rawLiveModels = list;
    } catch {}
  }

  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'medium', 'high', 'xhigh', 'max'];

  const fallbackKiroModels = [
    { id: 'auto', label: 'Kiro Auto (1x Credits • Smart Routing • 1M)', isFree: true, contextWindow: 1000000, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5 (1.3x)', isFree: false, contextWindow: 200000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true },
    { id: 'claude-haiku-4.5', label: 'Claude Haiku 4.5 (0.4x)', isFree: false, contextWindow: 200000, defaultReasoningLevel: 'medium', supportedEfforts: ['low', 'medium', 'high'], visible: true },
    { id: 'deepseek-3.2', label: 'DeepSeek V3.2 (0.25x)', isFree: false, contextWindow: 164000, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'minimax-m2.5', label: 'MiniMax M2.5 (0.25x)', isFree: false, contextWindow: 196000, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'minimax-m2.1', label: 'MiniMax M2.1 (0.15x)', isFree: false, contextWindow: 196000, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'glm-5', label: 'GLM-5 (0.5x)', isFree: false, contextWindow: 200000, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'qwen3-coder-next', label: 'Qwen3 Coder Next (0.05x)', isFree: false, contextWindow: 256000, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
  ];

  const models = [];
  if (rawLiveModels.length > 0) {
    for (const lm of rawLiveModels) {
      const id = safeText(lm?.id || lm?.modelId || lm?.model_id || lm?.name);
      if (!id) continue;
      const mult = Number(lm?.creditMultiplier ?? lm?.multiplier ?? lm?.rate_multiplier);
      const isFreeModel = id === 'auto' || lm?.isFree === true || mult === 0 || id === 'amazon/ergo-1.0';
      const rawName = safeText(lm?.label || lm?.displayName || lm?.model_name || lm?.name) || id;
      const baseLabel = id === 'auto' && /^auto$/i.test(rawName) ? 'Kiro Auto' : rawName;
      const ctxWin = Number(lm?.contextWindow || lm?.context_window_tokens || 200000) || 200000;
      const supportsModelEffort = /^claude-/i.test(id);
      const item = {
        id,
        label: Number.isFinite(mult) ? `${baseLabel} (${mult}x)` : baseLabel,
        isFree: isFreeModel,
        contextWindow: ctxWin,
        defaultReasoningLevel: supportsModelEffort ? 'high' : '',
        supportedEfforts: supportsModelEffort ? defaultEfforts : [],
        visible: true,
      };
      if (quotaInfo) item.quotaInfo = quotaInfo;
      models.push(item);
    }
  }
  if (models.length === 0) {
    for (const fm of fallbackKiroModels) {
      models.push(quotaInfo ? { ...fm, quotaInfo } : fm);
    }
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['CLI', 'IDE', 'API'];

  return {
    providerId: spec.id || 'kiro',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'ide',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'CLI',
    leadWriteCapable: Boolean(spec.leadWriteCapable ?? true),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'Kiro',
    vendor: spec.vendor || 'aws',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: quota || rawLiveModels.length > 0 ? 'kiro_ide_and_cli' : 'providers_catalog',
    defaultCommand: detectedPath || spec.defaultCommand || 'kiro-cli',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['chat', '--no-interactive', '--trust-all-tools'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--effort',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    quota,
    kiroMeta: {
      ideVersion,
      cliSemver,
      ideLoggedIn,
      cliLoggedIn,
      cliIdentity: cliWhoamiText,
      authProvider,
      authMethod,
      autonomyMode: ideUsage?.autonomyMode || '',
      cliPath: detectedPath,
      steeringDir: path.join(kiroHome, 'steering'),
    },
    models,
  };
}
