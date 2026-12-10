import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileExists, probeCommandOnPath } from './probes.mjs';
import { hasNonEmptyCredentialValue } from './provider-utils.mjs';
import { fetchChecked } from '../http-egress.mjs';

const dshApiKeyProbeCache = new Map();

function extractYamlScalarField(blockText, fieldName) {
  const match = String(blockText || '').match(new RegExp(`(?:^|\\n)\\s*${fieldName}:\\s*["']?([^\\s"'\\r\\n]+)["']?`));
  return match ? match[1].trim() : '';
}

function inspectDshCredentialsYaml(rawYaml) {
  const text = String(rawYaml || '');
  if (!text.trim()) {
    return { hasPlatformGrant: false, accountIssuer: '', hasBrowserSession: false };
  }
  const platformIdx = text.indexOf('deepseek-account-platform/default:');
  let hasPlatformGrant = false;
  let accountIssuer = '';
  if (platformIdx !== -1) {
    const slice = text.slice(platformIdx, platformIdx + 600);
    const tokenVal = extractYamlScalarField(slice, 'token');
    hasPlatformGrant = hasNonEmptyCredentialValue(tokenVal);
    accountIssuer = extractYamlScalarField(slice, 'issuer');
  }
  const hasBrowserSession = text.includes('client-connection/browser-session:') && hasNonEmptyCredentialValue(extractYamlScalarField(text.slice(text.indexOf('client-connection/browser-session:')), 'secret'));
  return { hasPlatformGrant, accountIssuer, hasBrowserSession };
}

function inspectDshCordisPatchYaml(rawYaml) {
  const text = String(rawYaml || '');
  if (!text.trim()) return { activeProvider: '', activeModel: '' };
  const idx = text.indexOf('agent-default-model');
  const slice = idx !== -1 ? text.slice(idx, idx + 400) : text;
  const activeProvider = extractYamlScalarField(slice, 'provider');
  const activeModel = extractYamlScalarField(slice, 'model');
  return { activeProvider, activeModel };
}

/**
 * Discovers DeepSeek Harness (@deepseek-ai/dsh CLI + DeepSeek Harness Desktop IDE + account grants + DEEPSEEK_API_KEY).
 * @param {object} spec Provider specification entry from providers-catalog.json.
 * @param {object} options Optional sandbox overrides for isolated testing.
 * @returns {Promise<object>} Normalized DeepSeek Harness adapter status and model catalog.
 */
export async function discoverDeepSeekHarnessCatalog(spec = {}, options = {}) {
  const {
    dshHomeOverride = '',
    dshProgramsOverride = '',
    dshBinOverride = '',
    dshEnvOverride = null,
    dshAuthOverride = null,
  } = options;

  const isolatedSandbox = Boolean(
    dshHomeOverride
    || dshProgramsOverride
    || dshBinOverride
    || dshEnvOverride
    || dshAuthOverride !== null
    || options.grokHomeOverride
    || options.kimiHomeOverride
    || options.minimaxHomeOverride
    || options.kiroHomeOverride
    || options.zcodeHomeOverride
    || options.copilotHomeOverride
    || options.qoderHomeOverride
    || options.workbuddyHomeOverride
    || options.mimoAppDataOverride,
  );
  const envSource = dshEnvOverride || (isolatedSandbox ? {} : process.env);

  let detectedPath = '';
  let cliInstalled = false;
  let cliSemver = '';
  if (dshBinOverride) {
    cliInstalled = await fileExists(dshBinOverride);
    if (cliInstalled) detectedPath = dshBinOverride;
  } else if (!isolatedSandbox) {
    const npmCmd = path.join(envSource.APPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'dsh.cmd');
    if (await fileExists(npmCmd)) {
      cliInstalled = true;
      detectedPath = npmCmd;
    } else {
      const probed = await probeCommandOnPath('dsh');
      if (probed.found) {
        cliInstalled = true;
        detectedPath = probed.resolved;
      }
    }
  }

  if (cliInstalled) {
    const baseBinDir = path.dirname(detectedPath);
    const pkgCandidates = [
      path.join(baseBinDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
      path.join(path.dirname(baseBinDir), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    ];
    for (const pkgPath of pkgCandidates) {
      try {
        const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
        if (pkg?.version) {
          cliSemver = String(pkg.version).trim();
          break;
        }
      } catch {
        // Optional package metadata
      }
    }
  }

  const programsDir = dshProgramsOverride || (isolatedSandbox
    ? ''
    : path.join(envSource.LOCALAPPDATA || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'DeepSeek Harness'));
  const desktopExe = programsDir ? path.join(programsDir, 'DeepSeek Harness.exe') : '';
  const desktopInstalled = desktopExe ? await fileExists(desktopExe) : false;
  let desktopVersion = '';
  if (programsDir) {
    for (const rel of [path.join('resources', 'runtime', 'primary-runtime', 'runtime.json'), path.join('resources', 'app', 'package.json')]) {
      try {
        const meta = JSON.parse(await fs.readFile(path.join(programsDir, rel), 'utf8'));
        const ver = meta?.desktopVersion || meta?.version;
        if (ver) {
          desktopVersion = String(ver).trim();
          break;
        }
      } catch {
        // Optional version metadata
      }
    }
  }

  const dshHome = dshHomeOverride || (isolatedSandbox ? '' : path.join(os.homedir(), '.dsh'));
  let credMeta = { hasPlatformGrant: false, accountIssuer: '', hasBrowserSession: false };
  let profileMeta = { activeProvider: '', activeModel: '' };
  if (dshHome) {
    try {
      const credRaw = await fs.readFile(path.join(dshHome, '.credentials.yaml'), 'utf8');
      credMeta = inspectDshCredentialsYaml(credRaw);
    } catch {
      // Optional credentials store
    }
    for (const profName of ['desktop', 'headless']) {
      try {
        const patchRaw = await fs.readFile(path.join(dshHome, 'profiles', profName, 'cordis.patch.yml'), 'utf8');
        const parsed = inspectDshCordisPatchYaml(patchRaw);
        if (parsed.activeModel || parsed.activeProvider) {
          profileMeta = parsed;
          break;
        }
      } catch {
        // Optional profile patch
      }
    }
  }

  const rawApiKey = String(envSource.DEEPSEEK_API_KEY || '').trim();
  const hasApiKeyEnv = hasNonEmptyCredentialValue(rawApiKey);
  let apiKeyValid = false;
  let apiKeyError = '';
  let hasPlatformGrant = credMeta.hasPlatformGrant;

  if (dshAuthOverride && typeof dshAuthOverride === 'object') {
    apiKeyValid = dshAuthOverride.apiKeyValid !== undefined ? Boolean(dshAuthOverride.apiKeyValid) : hasApiKeyEnv;
    if (dshAuthOverride.hasPlatformGrant !== undefined) hasPlatformGrant = Boolean(dshAuthOverride.hasPlatformGrant);
    if (dshAuthOverride.apiKeyError) apiKeyError = String(dshAuthOverride.apiKeyError);
  } else if (hasApiKeyEnv && !isolatedSandbox) {
    const cacheKey = crypto.createHash('sha256').update(rawApiKey).digest('hex');
    const nowMs = Date.now();
    const cached = dshApiKeyProbeCache.get(cacheKey);
    if (cached && nowMs - cached.checkedAtMs < 5 * 60 * 1000) {
      apiKeyValid = cached.apiKeyValid;
      apiKeyError = cached.apiKeyError;
    } else {
      try {
        const res = await fetchChecked('deepseek', 'https://api.deepseek.com/models', {
          headers: { Authorization: `Bearer ${rawApiKey}` },
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) {
          apiKeyValid = true;
        } else if (res.status === 401 || res.status === 403) {
          apiKeyValid = false;
          apiKeyError = `HTTP ${res.status}`;
        } else {
          apiKeyValid = true;
        }
      } catch {
        apiKeyValid = false;
        apiKeyError = 'PROBE_UNAVAILABLE';
      }
      dshApiKeyProbeCache.set(cacheKey, { apiKeyValid, apiKeyError, checkedAtMs: nowMs });
    }
  } else if (hasApiKeyEnv) {
    apiKeyValid = true;
  }

  const installed = Boolean(cliInstalled || desktopInstalled);
  const desktopReady = Boolean((desktopInstalled || cliInstalled) && hasPlatformGrant);
  let authStatus = 'NOT_INSTALLED';
  let authReady = false;
  if (cliInstalled && apiKeyValid) {
    authStatus = 'READY_CLI';
    authReady = true;
  } else if (apiKeyValid) {
    authStatus = 'READY_API';
    authReady = true;
  } else if (desktopReady) {
    authStatus = 'READY_IDE_DESKTOP';
    authReady = true;
  } else if (installed) {
    authStatus = 'NEEDS_LOGIN';
    authReady = false;
  }

  let cliVersion = 'not_on_path';
  if (desktopInstalled && cliInstalled) {
    cliVersion = `DeepSeek Harness ${desktopVersion || 'Desktop'} + dsh ${cliSemver || 'CLI'}`.trim();
  } else if (desktopInstalled) {
    cliVersion = `DeepSeek Harness ${desktopVersion || 'Desktop'}`.trim();
  } else if (cliInstalled) {
    cliVersion = `dsh ${cliSemver || 'CLI'}`.trim();
  }

  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'medium', 'high', 'max'];
  const baseModels = Array.isArray(spec.models) && spec.models.length > 0
    ? spec.models
    : [
      { id: 'deepseek-flash', label: 'DeepSeek-V4.1-Flash [1M]', visible: true, supportsImages: true, efforts: defaultEfforts, defaultEffort: 'high', maxOutputTokens: 256000 },
      { id: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro [1M]', visible: true, efforts: defaultEfforts, defaultEffort: 'high', maxOutputTokens: 256000 },
      { id: 'deepseek-v4-flash', label: 'DeepSeek-V4-Flash [1M]', visible: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', maxOutputTokens: 128000 },
      { id: 'deepseek-reasoner', label: 'DeepSeek-Reasoner (R1)', visible: true, efforts: ['high', 'max'], defaultEffort: 'high', maxOutputTokens: 64000 },
      { id: 'deepseek-chat', label: 'DeepSeek-Chat (V3.2)', visible: true, efforts: ['low', 'medium'], defaultEffort: 'medium', maxOutputTokens: 64000 },
    ];

  const activeModelId = profileMeta.activeModel || 'deepseek-flash';
  const models = baseModels.map((m) => ({
    ...m,
    efforts: Array.isArray(m.efforts) && m.efforts.length > 0 ? m.efforts : defaultEfforts,
    defaultEffort: m.defaultEffort || 'high',
    isDefault: m.id === activeModelId,
  }));
  if (profileMeta.activeModel && !models.some((m) => m.id === profileMeta.activeModel)) {
    models.unshift({
      id: profileMeta.activeModel,
      label: `${profileMeta.activeModel} (Active Profile)`,
      visible: true,
      efforts: defaultEfforts,
      defaultEffort: 'high',
      isDefault: true,
    });
  }

  return {
    providerId: spec.id || 'deepseek-harness',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'cli',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels: Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
      ? spec.supportedChannels
      : ['CLI', 'API', 'IDE'],
    defaultChannel: spec.defaultChannel || 'IDE',
    leadWriteCapable: spec.leadWriteCapable !== undefined ? Boolean(spec.leadWriteCapable) : true,
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 2,
    apiEnvHints: Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0 ? spec.apiEnvHints : ['DEEPSEEK_API_KEY'],
    apiKeyDetected: hasApiKeyEnv,
    displayName: spec.displayName || 'DeepSeek Harness',
    vendor: spec.vendor || 'deepseek',
    installed,
    liveOnline: authReady,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: cliInstalled ? 'dsh' : (desktopInstalled ? 'DeepSeek Harness.exe' : ''),
    source: 'deepseek_harness_local',
    defaultCommand: spec.defaultCommand || 'dsh',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['--profile', 'headless', '--approval-policy', 'never'],
    modelFlag: spec.modelFlag || '',
    effortFlag: spec.effortFlag || '',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    quota: null,
    dshMeta: {
      cliSemver,
      desktopVersion,
      desktopInstalled,
      cliInstalled,
      hasPlatformGrant,
      hasBrowserSession: credMeta.hasBrowserSession,
      accountIssuer: credMeta.accountIssuer,
      activeProvider: profileMeta.activeProvider,
      activeModel: activeModelId,
      apiKeyDetected: hasApiKeyEnv,
      apiKeyValid,
      apiKeyError,
      cliPath: detectedPath,
    },
    models,
  };
}
