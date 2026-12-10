import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { execFileAsync, fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { hasNonEmptyCredentialValue, safeText } from './provider-utils.mjs';

const GROK_CLI_CACHE = new Map();
const GROK_CLI_CACHE_TTL_MS = 30_000;

/**
 * Discovers Grok Bot Desktop (`Grok Bot.exe` + daemon) & Grok Build CLI (`grok.exe` + `models_cache.json` + `auth.json`).
 */
export async function discoverGrokBotCatalog(spec = {}, options = {}) {
  const {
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
    kiroHomeOverride = '',
    kiroAppDataOverride = '',
    kiroProgramsOverride = '',
    kiroCliBinOverride = '',
    kiroAwsCacheOverride = '',
    kiroWhoamiOverride = null,
    minimaxHomeOverride = '',
    minimaxCodeDirOverride = '',
    minimaxProgramsOverride = '',
    minimaxCliBinOverride = '',
    kimiHomeOverride = '',
    kimiDesktopAppDataOverride = '',
    kimiProgramsOverride = '',
    kimiBinOverride = '',
    grokHomeOverride = '',
    grokBotDirOverride = '',
    grokDesktopAppDataOverride = '',
    grokProgramsOverride = '',
    grokBinOverride = '',
    grokEnvOverride = null,
    grokAuthOverride = null,
  } = options || {};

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
    || kiroHomeOverride
    || kiroAppDataOverride
    || kiroProgramsOverride
    || kiroCliBinOverride
    || kiroAwsCacheOverride
    || kiroWhoamiOverride
    || minimaxHomeOverride
    || minimaxCodeDirOverride
    || minimaxProgramsOverride
    || minimaxCliBinOverride
    || kimiHomeOverride
    || kimiDesktopAppDataOverride
    || kimiProgramsOverride
    || kimiBinOverride,
  ) && !grokHomeOverride && !grokBotDirOverride && !grokDesktopAppDataOverride && !grokProgramsOverride && !grokBinOverride;

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

  const grokHome = grokHomeOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_grok_home__') : path.join(os.homedir(), '.grok')
  );
  const grokBotDir = grokBotDirOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_grokbot_dir__') : path.join(os.homedir(), '.grokbot')
  );
  const grokDesktopAppData = grokDesktopAppDataOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_grok_desktop_appdata__') : path.join(appDataRoot, 'Grok Bot')
  );
  const grokPrograms = grokProgramsOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_grok_programs__') : path.join(localAppData, 'Programs', 'Grok Bot')
  );
  const envMap = grokEnvOverride || (isolatedSandbox ? {} : process.env);
  const allowHostProbes = !isolatedSandbox
    && !grokHomeOverride
    && !grokBotDirOverride
    && !grokDesktopAppDataOverride
    && !grokProgramsOverride
    && !grokBinOverride;

  let detectedBin = '';
  let detectedPath = '';
  if (grokBinOverride && await fileExists(grokBinOverride)) {
    detectedBin = path.basename(grokBinOverride);
    detectedPath = grokBinOverride;
  } else if (!isolatedSandbox) {
    const nativeExe = path.join(grokHome, 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok');
    if (await fileExists(nativeExe)) {
      detectedBin = 'grok';
      detectedPath = nativeExe;
    } else if (allowHostProbes) {
      const pathProbe = await probeCommandOnPath('grok');
      if (pathProbe.found) {
        detectedBin = 'grok';
        detectedPath = pathProbe.resolved;
      }
    }
  }

  let cliSemver = '';
  if (detectedPath && !/\.(cmd|bat|ps1)$/i.test(detectedPath)) {
    const vProbe = await runQuickVersion(detectedPath, ['--version'], 2500);
    const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(vProbe.ok ? vProbe.versionText : '');
    if (m) cliSemver = m[0];
  }

  const modelsCache = await readJsonSafe(path.join(grokHome, 'models_cache.json'), null);
  if (!cliSemver && modelsCache?.grok_version) {
    const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(modelsCache.grok_version));
    if (m) cliSemver = m[0];
  }

  const desktopExeExists = await fileExists(path.join(grokPrograms, 'Grok Bot.exe'));
  const desktopStatus = await readJsonSafe(path.join(grokDesktopAppData, 'desktop-status.json'), null);
  const daemonMeta = await readJsonSafe(path.join(grokBotDir, 'local-exec-daemon.json'), null);
  const desktopVersion = safeText(desktopStatus?.appVersion);
  const desktopSignedIn = Boolean(desktopStatus?.signedIn);
  const desktopInstalled = Boolean(desktopExeExists || desktopVersion || desktopStatus);
  const daemonServing = Boolean(Number(daemonMeta?.servingAt || daemonMeta?.startedAt || 0) > 0);

  // Safe non-secret inspection of ~/.grok/auth.json
  const authJson = await readJsonSafe(path.join(grokHome, 'auth.json'), null);
  const authEntries = authJson && typeof authJson === 'object' ? Object.values(authJson) : [];
  const authRec = authEntries.find((r) => r && typeof r === 'object') || null;
  const email = safeText(authRec?.email);
  const team = safeText(authRec?.coding_data_team);
  const expiresMs = Date.parse(authRec?.expires_at || '');
  const hasStoredToken = Boolean(authRec && (hasNonEmptyCredentialValue(authRec.key) || hasNonEmptyCredentialValue(authRec.refresh_token)));
  const fileTokenUnexpired = Boolean(hasStoredToken && (!Number.isFinite(expiresMs) || expiresMs > Date.now()));

  let cliLoggedIn = false;
  if (grokAuthOverride && typeof grokAuthOverride === 'object') {
    cliLoggedIn = Boolean(grokAuthOverride.loggedIn);
  } else if (detectedPath && allowHostProbes) {
    const cacheKey = `grok:${detectedPath}`;
    const cached = GROK_CLI_CACHE.get(cacheKey);
    if (cached && (Date.now() - cached.tsMs) < GROK_CLI_CACHE_TTL_MS) {
      cliLoggedIn = cached.loggedIn;
    } else {
      let out = '';
      try {
        const res = await execFileAsync(detectedPath, ['models'], { timeout: 3500, windowsHide: true });
        out = `${res?.stdout || ''}\n${res?.stderr || ''}`;
      } catch (err) {
        out = `${err?.stdout || ''}\n${err?.stderr || ''}`;
      }
      cliLoggedIn = Boolean(out.trim() && !/not authenticated|not signed in/i.test(out));
      GROK_CLI_CACHE.set(cacheKey, { tsMs: Date.now(), loggedIn: cliLoggedIn });
    }
  } else {
    cliLoggedIn = fileTokenUnexpired;
  }

  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0 ? spec.apiEnvHints : ['XAI_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  const cliInstalled = Boolean(detectedPath);
  const installed = Boolean(cliInstalled || desktopInstalled);
  const authReady = Boolean(cliInstalled && (cliLoggedIn || apiKeyDetected));
  const liveOnline = Boolean(authReady || (desktopInstalled && desktopSignedIn));
  const authStatus = authReady
    ? 'READY_CLI'
    : (desktopInstalled && desktopSignedIn)
      ? 'READY_IDE_DESKTOP'
      : installed
        ? 'AUTH_REQUIRED'
        : 'NOT_INSTALLED';

  let cliVersion = 'not_on_path';
  if (desktopVersion && cliSemver) {
    cliVersion = `Grok Bot ${desktopVersion} (CLI ${cliSemver})`;
  } else if (cliSemver) {
    cliVersion = `Grok CLI ${cliSemver}`;
  } else if (desktopVersion) {
    cliVersion = `Grok Bot ${desktopVersion}`;
  } else if (installed) {
    cliVersion = detectedBin || 'Grok Bot';
  }

  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'medium', 'high', 'xhigh'];

  const cachedModelsObj = modelsCache?.models && typeof modelsCache.models === 'object' ? modelsCache.models : null;
  const models = [];
  if (cachedModelsObj) {
    for (const [idKey, entry] of Object.entries(cachedModelsObj)) {
      const info = entry?.info || entry || {};
      const id = safeText(info.id || idKey);
      if (!id) continue;
      const ctxWin = Number(info.context_window || 256000) || 256000;
      const ctxList = Array.isArray(info.context_windows) ? info.context_windows.map(Number).filter(Number.isFinite) : [];
      const maxCtx = ctxList.length > 0 ? Math.max(...ctxList) : ctxWin;
      const efforts = Array.isArray(info.reasoning_efforts)
        ? info.reasoning_efforts.map((e) => safeText(e?.value || e?.id)).filter(Boolean)
        : defaultEfforts;
      const defEff = safeText(info.reasoning_efforts?.find?.((e) => e?.default)?.value) || 'high';
      const baseName = safeText(info.name) || id;
      models.push({
        id,
        label: `${baseName} (${Math.round(ctxWin / 1000)}K–${Math.round(maxCtx / 1000)}K)`,
        description: safeText(info.description),
        isFree: false,
        contextWindow: ctxWin,
        maxContextWindow: maxCtx,
        defaultReasoningLevel: defEff,
        supportedEfforts: efforts,
        visible: true,
      });
    }
  }
  if (models.length === 0) {
    models.push(
      { id: 'grok-4.7', label: 'Grok 4.7 (Frontier • 256K–500K)', isFree: false, contextWindow: 256000, maxContextWindow: 500000, defaultReasoningLevel: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
      { id: 'grok-4.7-build-fast', label: 'Grok 4.7 Fast (2x • 256K–500K)', isFree: false, contextWindow: 256000, maxContextWindow: 500000, defaultReasoningLevel: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
      { id: 'grok-4.6', label: 'Grok 4.6 (256K–500K)', isFree: false, contextWindow: 256000, maxContextWindow: 500000, defaultReasoningLevel: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
      { id: 'grok-4.5', label: 'Grok 4.5 (256K–500K)', isFree: false, contextWindow: 256000, maxContextWindow: 500000, defaultReasoningLevel: 'high', supportedEfforts: ['low', 'medium', 'high'], visible: true },
    );
  }

  let quota = null;
  if (desktopSignedIn || cliLoggedIn || apiKeyDetected) {
    quota = {
      planTier: apiKeyDetected ? 'xAI API Key' : (desktopSignedIn ? `Grok Bot ${desktopVersion || 'Desktop'}` : 'Grok Build CLI'),
      isFreePlan: false,
      lowestQuotaPercent: null,
      resetTime: null,
      source: desktopSignedIn ? 'grok_desktop_status' : (cliLoggedIn ? 'grok_cli_auth' : 'grok_api_env'),
    };
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['CLI', 'IDE', 'API'];

  return {
    providerId: spec.id || 'grok-bot',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'IDE',
    leadWriteCapable: Boolean(spec.leadWriteCapable ?? true),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 2,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'Grok Bot',
    vendor: spec.vendor || 'xai',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: installed ? 'grok_desktop_and_cli' : 'providers_catalog',
    defaultCommand: detectedPath || spec.defaultCommand || 'grok',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['--output-format', 'json', '--permission-mode', 'acceptEdits', '-p'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--reasoning-effort',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    quota,
    grokMeta: {
      cliSemver,
      desktopVersion,
      desktopInstalled,
      desktopSignedIn,
      daemonServing,
      cliLoggedIn,
      email,
      team,
      cliPath: detectedPath,
    },
    models,
  };
}
