import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { execFileAsync, fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { safeText } from './provider-utils.mjs';

export async function discoverQoderCatalog(spec = {}, options = {}) {
  const {
    qoderHomeOverride = '',
    qoderProgramsOverride = '',
    qoderBinOverride = '',
    qoderEnvOverride = null,
    qoderStatusOverride = null,
    workbuddyHomeOverride = '',
    workbuddyProgramsOverride = '',
    mimoAppDataOverride = '',
    mimoDataDirOverride = '',
    mimoBinOverride = '',
    copilotHomeOverride = '',
    copilotProgramsOverride = '',
    copilotBinOverride = '',
    zcodeHomeOverride = '',
    zcodeProgramsOverride = '',
    zcodeBinOverride = '',
    kiroHomeOverride = '',
    kiroAppDataOverride = '',
    kiroProgramsOverride = '',
    kiroCliBinOverride = '',
  } = options;

  const isolatedSandbox = Boolean(
    workbuddyHomeOverride
    || workbuddyProgramsOverride
    || mimoAppDataOverride
    || mimoDataDirOverride
    || mimoBinOverride
    || copilotHomeOverride
    || copilotProgramsOverride
    || copilotBinOverride
    || zcodeHomeOverride
    || zcodeProgramsOverride
    || zcodeBinOverride
    || kiroHomeOverride
    || kiroAppDataOverride
    || kiroProgramsOverride
    || kiroCliBinOverride,
  ) && !qoderHomeOverride && !qoderProgramsOverride && !qoderBinOverride && !qoderStatusOverride;

  const qoderHome = qoderHomeOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_qoder_home__')
      : path.join(os.homedir(), '.qoder')
  );
  const qoderPrograms = qoderProgramsOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_qoder_programs__')
      : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Qoder')
  );
  const envMap = qoderEnvOverride || (isolatedSandbox ? {} : process.env);

  const allowHostProbes = !isolatedSandbox && !qoderHomeOverride && !qoderProgramsOverride && !qoderBinOverride;
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const npmCliRoot = path.join(appDataRoot, 'npm', 'node_modules', '@qoder-ai', 'qodercli');
  const npmCliEntry = path.join(npmCliRoot, 'bundle', 'qodercli.js');

  let detectedBin = '';
  let detectedPath = '';
  let npmEntryExists = false;
  if (qoderBinOverride && await fileExists(qoderBinOverride)) {
    detectedBin = path.basename(qoderBinOverride);
    detectedPath = qoderBinOverride;
  } else if (allowHostProbes) {
    npmEntryExists = await fileExists(npmCliEntry);
    const hints = Array.isArray(spec.binaryHints) && spec.binaryHints.length > 0 ? spec.binaryHints : ['qodercli', 'qoder'];
    for (const hint of hints) {
      const res = await probeCommandOnPath(hint);
      if (res.found) {
        detectedBin = hint;
        detectedPath = res.resolved;
        break;
      }
    }
    if (!detectedBin && npmEntryExists) {
      detectedBin = 'qodercli';
      detectedPath = npmCliEntry;
    }
  }

  let cliSemver = '';
  if (npmEntryExists || (allowHostProbes && await fileExists(path.join(npmCliRoot, 'package.json')))) {
    const pkg = await readJsonSafe(path.join(npmCliRoot, 'package.json'), null);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(pkg?.version));
    if (vMatch) cliSemver = vMatch[0];
  } else if (qoderBinOverride && detectedPath) {
    const probe = await runQuickVersion(qoderBinOverride, ['--version'], 2000);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(probe.ok ? probe.versionText : '');
    if (vMatch) cliSemver = vMatch[0];
  }

  // Desktop App status detection (~/.qoder/.qoder-app-status.json + Qoder.exe)
  const appStatus = await readJsonSafe(path.join(qoderHome, '.qoder-app-status.json'), null);
  const desktopLoggedIn = Boolean(appStatus?.logged_in);
  const desktopVersion = safeText(appStatus?.version);
  const desktopDisplayName = safeText(appStatus?.name);
  const desktopExeExists = await fileExists(path.join(qoderPrograms, 'Qoder.exe'));

  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0
    ? spec.apiEnvHints
    : ['QODER_PERSONAL_ACCESS_TOKEN', 'QODER_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  let cliStatusLoggedIn = false;
  if (qoderStatusOverride && typeof qoderStatusOverride === 'object') {
    cliStatusLoggedIn = Boolean(qoderStatusOverride.logged_in);
  } else if (apiKeyDetected) {
    cliStatusLoggedIn = true;
  } else {
    try {
      const authUserStat = await fs.stat(path.join(qoderHome, '.auth', 'user'));
      cliStatusLoggedIn = authUserStat.isFile() && authUserStat.size > 0;
    } catch {
      cliStatusLoggedIn = false;
    }
    if (!cliStatusLoggedIn && detectedBin && allowHostProbes && npmEntryExists) {
      try {
        const { stdout } = await execFileAsync(process.execPath, [npmCliEntry, 'status', '--output', 'json'], {
          timeout: 12000,
          windowsHide: true,
        });
        const parsed = JSON.parse(String(stdout || '{}').trim());
        cliStatusLoggedIn = Boolean(parsed?.logged_in);
        if (!cliSemver && parsed?.version) {
          const vm = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(String(parsed.version));
          if (vm) cliSemver = vm[0];
        }
      } catch {
        cliStatusLoggedIn = false;
      }
    }
  }

  const cliInstalled = Boolean(detectedBin);
  const installed = Boolean(cliInstalled || desktopExeExists || desktopLoggedIn);
  const authReady = Boolean(apiKeyDetected || cliStatusLoggedIn);
  const liveOnline = Boolean(desktopLoggedIn || authReady);
  const authStatus = authReady
    ? 'READY_CLI'
    : desktopLoggedIn
      ? 'READY_IDE_DESKTOP'
      : cliInstalled
        ? 'AUTH_REQUIRED'
        : 'NOT_INSTALLED';

  let cliVersion = 'not_on_path';
  if (desktopVersion && cliSemver) {
    cliVersion = `Qoder ${desktopVersion} (CLI ${cliSemver})`;
  } else if (cliSemver) {
    cliVersion = `Qoder CLI ${cliSemver}`;
  } else if (desktopVersion) {
    cliVersion = `Qoder Desktop ${desktopVersion}`;
  } else if (cliInstalled) {
    cliVersion = `${detectedBin} on PATH`;
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['IDE', 'CLI', 'API'];
  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'medium', 'high', 'xhigh', 'max'];
  const models = Array.isArray(spec.models) && spec.models.length > 0
    ? spec.models
    : [
        { id: 'MiniMax-M4', label: 'MiniMax-M4 (Free • 0.0x)', isFree: true, contextWindow: 1000000, defaultReasoningLevel: 'xhigh', supportedEfforts: defaultEfforts, visible: true },
        { id: 'efficient', label: 'Efficient (Free • 0.0x)', isFree: true, contextWindow: 200000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true },
        { id: 'auto', label: 'Auto (Smart Routing • credits)', isFree: false, contextWindow: 1000000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true },
        { id: 'Qwen4-Max', label: 'Qwen4-Max (0.4x)', isFree: false, contextWindow: 1000000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true },
        { id: 'Qwen3.8-Max', label: 'Qwen3.8-Max (0.5x • Off-peak)', isFree: false, contextWindow: 1000000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true },
        { id: 'Step-5', label: 'Step-5 (New • 0.18x)', isFree: false, contextWindow: 1000000, defaultReasoningLevel: 'high', supportedEfforts: defaultEfforts, visible: true },
      ];

  return {
    providerId: spec.id || 'qoder',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'IDE',
    leadWriteCapable: Boolean(spec.leadWriteCapable ?? true),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'Qoder',
    vendor: spec.vendor || 'alibaba',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: desktopLoggedIn || cliInstalled ? 'qoder_cli_and_desktop' : 'providers_catalog',
    defaultCommand: spec.defaultCommand || 'qodercli',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0 ? spec.defaultArgs : ['-p', '--output-format', 'json'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--reasoning-effort',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    desktopMeta: {
      loggedIn: desktopLoggedIn,
      version: desktopVersion,
      displayName: desktopDisplayName,
      desktopInstalled: desktopExeExists,
    },
    models,
  };
}
