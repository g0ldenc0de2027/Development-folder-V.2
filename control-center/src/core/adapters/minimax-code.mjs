import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { hasNonEmptyCredentialValue, safeText } from './provider-utils.mjs';

function parseMiniMaxConfigYaml(yamlText = '') {
  const txt = String(yamlText || '');
  const defaultModelMatch = /^defaultModel:\s*([^\r\n#]+)/m.exec(txt);
  const effortMatch = /^defaultModelThinking:\s*\r?\n(?:\s+#.*\r?\n)*\s+effort:\s*([^\r\n#]+)/m.exec(txt);
  const baseUrlMatch = /^\s+baseURL:\s*([^\r\n#]+)/m.exec(txt);
  const ptcEnabled = /(?:^|\r?\n)beta:\s*\r?\n(?:\s+#.*\r?\n)*\s+ptc:\s*true\b/m.test(txt);
  const ctxMatch = /^defaultModelContextWindow:\s*(\d+)/m.exec(txt);
  const whitelistBlock = /(?:^|\r?\n)\s+whitelist:\s*\r?\n((?:\s+-\s+[^\r\n]+\r?\n)+)/m.exec(txt);
  const whitelist = whitelistBlock
    ? whitelistBlock[1]
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*-\s*/, '').trim())
        .filter(Boolean)
    : [];
  const discoveredModels = [];
  const modelKeyRegex = /^\s{6}(MiniMax-[A-Za-z0-9._-]+):/gm;
  let m;
  while ((m = modelKeyRegex.exec(txt)) !== null) {
    if (m[1] && !discoveredModels.includes(m[1])) discoveredModels.push(m[1]);
  }
  return {
    defaultModel: safeText(defaultModelMatch?.[1]).replace(/^['"]|['"]$/g, ''),
    defaultEffort: safeText(effortMatch?.[1]).replace(/^['"]|['"]$/g, ''),
    baseURL: safeText(baseUrlMatch?.[1]).replace(/^['"]|['"]$/g, ''),
    ptcEnabled,
    defaultContextWindow: Number(ctxMatch?.[1] || 512000) || 512000,
    whitelist,
    discoveredModels,
  };
}

function compareSimpleSemver(a = '', b = '') {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

/**
 * Discovers MiniMax Code (`mcode` CLI + Desktop App + Managed OAuth + config.yaml models).
 */
export async function discoverMiniMaxCodeCatalog(spec = {}, options = {}) {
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
    minimaxEnvOverride = null,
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
    || kiroWhoamiOverride,
  ) && !minimaxHomeOverride && !minimaxCodeDirOverride && !minimaxProgramsOverride && !minimaxCliBinOverride;

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

  const minimaxHome = minimaxHomeOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_minimax_home__') : path.join(os.homedir(), '.minimax')
  );
  const minimaxCodeDir = minimaxCodeDirOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_minimax_code_dir__') : path.join(os.homedir(), '.minimax-code')
  );
  const minimaxPrograms = minimaxProgramsOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_minimax_programs__') : path.join(localAppData, 'Programs', 'MiniMax Code')
  );
  const envMap = minimaxEnvOverride || (isolatedSandbox ? {} : process.env);
  const allowHostProbes = !isolatedSandbox
    && !minimaxHomeOverride
    && !minimaxCodeDirOverride
    && !minimaxProgramsOverride
    && !minimaxCliBinOverride;

  let detectedBin = '';
  let detectedPath = '';
  let cliSemver = '';

  const readSemverFile = async (p) => {
    try {
      const txt = safeText(await fs.readFile(p, 'utf8'));
      const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(txt);
      return m ? m[0] : '';
    } catch {
      return '';
    }
  };

  if (minimaxCliBinOverride && await fileExists(minimaxCliBinOverride)) {
    detectedBin = path.basename(minimaxCliBinOverride);
    detectedPath = minimaxCliBinOverride;
    cliSemver = await readSemverFile(path.join(minimaxCodeDir, 'current'));
    if (!cliSemver && !/\.(cmd|bat|ps1)$/i.test(detectedPath)) {
      const vProbe = await runQuickVersion(detectedPath, ['--version'], 2000);
      const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(vProbe.ok ? vProbe.versionText : '');
      if (m) cliSemver = m[0];
    }
  } else if (!isolatedSandbox) {
    const candidates = [];
    const npmBin = path.join(appDataRoot, 'npm', process.platform === 'win32' ? 'mcode.cmd' : 'mcode');
    const npmPkgPath = path.join(appDataRoot, 'npm', 'node_modules', '@minimax-ai', 'code', 'package.json');
    if (allowHostProbes && await fileExists(npmBin)) {
      const npmPkg = await readJsonSafe(npmPkgPath, null);
      const ver = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(npmPkg?.version))?.[0] || '';
      candidates.push({ bin: 'mcode', resolved: npmBin, semver: ver });
    }
    const prefixBin = path.join(minimaxCodeDir, process.platform === 'win32' ? 'mcode.cmd' : 'mcode');
    if (await fileExists(prefixBin)) {
      const ver = await readSemverFile(path.join(minimaxCodeDir, 'current'));
      candidates.push({ bin: 'mcode', resolved: prefixBin, semver: ver });
    }
    if (candidates.length === 0 && allowHostProbes) {
      const pathProbe = await probeCommandOnPath('mcode');
      if (pathProbe.found) {
        candidates.push({ bin: 'mcode', resolved: pathProbe.resolved, semver: '' });
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => compareSimpleSemver(b.semver, a.semver));
      detectedBin = candidates[0].bin;
      detectedPath = candidates[0].resolved;
      cliSemver = candidates[0].semver;
    }
  }

  const desktopExeExists = await fileExists(path.join(minimaxPrograms, 'MiniMax Code.exe'));

  const regionPref = await readJsonSafe(path.join(minimaxHome, 'preferences', 'mcode-region.json'), null);
  const region = safeText(regionPref?.regions?.prod) || 'en';

  // OAuth & Desktop credential metadata ONLY (never expose secret values!)
  const authState = await readJsonSafe(path.join(minimaxHome, 'auth', 'prod', region, 'mcode-public', 'auth-state.json'), null);
  const authJson = await readJsonSafe(path.join(minimaxHome, 'auth', 'prod', region, 'mcode-public', 'auth.json'), null);
  const authRecords = authJson?.records && typeof authJson.records === 'object' ? Object.values(authJson.records) : [];
  const hasOAuthToken = authRecords.some((r) => hasNonEmptyCredentialValue(r?.refreshToken) || hasNonEmptyCredentialValue(r?.accessToken));
  const oauthAuthenticated = Boolean(authState?.status === 'authenticated' || hasOAuthToken);

  const lra = await readJsonSafe(path.join(minimaxHome, 'local-runtime.auth.json'), null);
  const desktopLoggedIn = Boolean(hasNonEmptyCredentialValue(lra?.auth?.accessToken));
  const userName = safeText(lra?.auth?.userName);

  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0 ? spec.apiEnvHints : ['MINIMAX_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  let yamlParsed = { defaultModel: '', defaultEffort: 'high', baseURL: '', ptcEnabled: true, defaultContextWindow: 512000, whitelist: [], discoveredModels: [] };
  try {
    const yamlRaw = await fs.readFile(path.join(minimaxHome, 'config.yaml'), 'utf8');
    yamlParsed = parseMiniMaxConfigYaml(yamlRaw);
  } catch {}

  const cliInstalled = Boolean(detectedPath);
  const installed = Boolean(cliInstalled || desktopExeExists);
  const authReady = Boolean(cliInstalled && (oauthAuthenticated || apiKeyDetected));
  const liveOnline = Boolean(authReady || (desktopExeExists && desktopLoggedIn));
  const authStatus = authReady
    ? 'READY_CLI'
    : (desktopExeExists && desktopLoggedIn)
      ? 'READY_IDE_DESKTOP'
      : installed
        ? 'AUTH_REQUIRED'
        : 'NOT_INSTALLED';

  const cliVersion = cliSemver
    ? `MiniMax Code (CLI ${cliSemver})`
    : cliInstalled
      ? `${detectedBin} on PATH`
      : desktopExeExists
        ? 'MiniMax Code Desktop'
        : 'not_on_path';

  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'medium', 'high', 'xhigh', 'max'];

  const modelSpecs = new Map([
    ['minimax/MiniMax-M3.1-Flash', { id: 'minimax/MiniMax-M3.1-Flash', label: 'MiniMax-M3.1-Flash (Free • 512K–1M • Adaptive)', isFree: true, contextWindow: 512000, maxContextWindow: 1000000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true }],
    ['minimax/MiniMax-M3', { id: 'minimax/MiniMax-M3', label: 'MiniMax-M3 (Free • 512K–1M • Fallback)', isFree: true, contextWindow: 512000, maxContextWindow: 1000000, defaultReasoningLevel: '', supportedEfforts: [], visible: true }],
    ['minimax/MiniMax-M4', { id: 'minimax/MiniMax-M4', label: 'MiniMax-M4 (Pro / Credits • Advisor • 400K–1M)', isFree: false, contextWindow: 400000, maxContextWindow: 1000000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true }],
  ]);

  const rawDiscovered = [...(yamlParsed.whitelist || []), ...(yamlParsed.discoveredModels || [])];
  for (const name of rawDiscovered) {
    const fullId = name.includes('/') ? name : `minimax/${name}`;
    if (!modelSpecs.has(fullId)) {
      modelSpecs.set(fullId, {
        id: fullId,
        label: name,
        isFree: false,
        contextWindow: 512000,
        maxContextWindow: 1000000,
        defaultReasoningLevel: 'high',
        supportedEfforts: defaultEfforts,
        visible: true,
      });
    }
  }

  const models = [
    modelSpecs.get('minimax/MiniMax-M3.1-Flash'),
    modelSpecs.get('minimax/MiniMax-M3'),
    modelSpecs.get('minimax/MiniMax-M4'),
    ...[...modelSpecs.entries()]
      .filter(([id]) => id !== 'minimax/MiniMax-M3.1-Flash' && id !== 'minimax/MiniMax-M3' && id !== 'minimax/MiniMax-M4')
      .map(([, item]) => item),
  ].filter(Boolean);

  let quota = null;
  if (oauthAuthenticated || apiKeyDetected || desktopLoggedIn) {
    quota = {
      planTier: oauthAuthenticated
        ? 'MiniMax Managed OAuth (Free M3.1-Flash & M3)'
        : apiKeyDetected
          ? 'MiniMax API Key'
          : 'MiniMax Code Desktop',
      isFreePlan: Boolean(oauthAuthenticated && !apiKeyDetected),
      lowestQuotaPercent: 100,
      resetTime: null,
      freeModels: ['minimax/MiniMax-M3.1-Flash', 'minimax/MiniMax-M3'],
      m4RequiresCredits: Boolean(oauthAuthenticated && !apiKeyDetected),
      source: oauthAuthenticated ? 'minimax_oauth_state' : (apiKeyDetected ? 'minimax_api_env' : 'minimax_desktop_auth'),
    };
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['CLI', 'IDE', 'API'];

  return {
    providerId: spec.id || 'minimax-code',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'CLI',
    leadWriteCapable: Boolean(spec.leadWriteCapable ?? true),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 2,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'MiniMax Code',
    vendor: spec.vendor || 'minimax',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: installed ? 'minimax_oauth_and_config' : 'providers_catalog',
    defaultCommand: detectedPath || spec.defaultCommand || 'mcode',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['exec', '--permission', 'full', '--prompt-mode', 'coding', '--mode', 'standard', '--ptc', '--output-format', 'json'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--effort',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    quota,
    minimaxMeta: {
      cliSemver,
      desktopInstalled: desktopExeExists,
      oauthAuthenticated,
      desktopLoggedIn,
      region,
      ptcEnabled: yamlParsed.ptcEnabled,
      defaultModel: yamlParsed.defaultModel || 'minimax/MiniMax-M3.1-Flash',
      userName,
      cliPath: detectedPath,
      baseURL: yamlParsed.baseURL,
    },
    models,
  };
}
