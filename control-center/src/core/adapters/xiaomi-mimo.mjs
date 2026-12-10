import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { hasNonEmptyCredentialValue, safeText } from './provider-utils.mjs';

export async function discoverXiaomiMimoCatalog(spec = {}, options = {}) {
  const {
    mimoAppDataOverride = '',
    mimoDataDirOverride = '',
    mimoBinOverride = '',
    mimoEnvOverride = null,
    workbuddyHomeOverride = '',
    workbuddyProgramsOverride = '',
    qoderHomeOverride = '',
    qoderProgramsOverride = '',
    qoderBinOverride = '',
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
    || qoderHomeOverride
    || qoderProgramsOverride
    || qoderBinOverride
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
  ) && !mimoAppDataOverride
    && !mimoDataDirOverride
    && !mimoBinOverride;

  const exeName = process.platform === 'win32' ? 'mimo.exe' : 'mimo';
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const appDataDir = mimoAppDataOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_mimo_appdata__')
      : path.join(appDataRoot, 'Xiaomi MiMo AI')
  );
  const mimoDataDir = mimoDataDirOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_mimo_data__')
      : path.join(os.homedir(), '.local', 'share', 'mimocode')
  );
  const envMap = mimoEnvOverride || (isolatedSandbox ? {} : process.env);

  const npmVendorDir = path.join(appDataRoot, 'npm', 'node_modules', '@mimo-ai', 'cli');
  const npmVendorExe = path.join(npmVendorDir, 'vendor', exeName);
  const nativeExe = path.join(os.homedir(), '.mimocode', 'bin', exeName);

  const mimoBinExists = mimoBinOverride ? await fileExists(mimoBinOverride) : false;
  const allowHostProbes = !isolatedSandbox && !mimoAppDataOverride && !mimoDataDirOverride && !mimoBinOverride;
  const vendorExeExists = allowHostProbes ? await fileExists(npmVendorExe) : false;
  const nativeExeExists = allowHostProbes ? await fileExists(nativeExe) : false;

  let detectedBin = '';
  let detectedPath = '';
  if (mimoBinExists) {
    detectedBin = path.basename(mimoBinOverride);
    detectedPath = mimoBinOverride;
  } else if (vendorExeExists) {
    detectedBin = 'mimo';
    detectedPath = npmVendorExe;
  } else if (nativeExeExists) {
    detectedBin = 'mimo';
    detectedPath = nativeExe;
  } else if (allowHostProbes) {
    const hints = Array.isArray(spec.binaryHints) && spec.binaryHints.length > 0 ? spec.binaryHints : ['mimo'];
    for (const hint of hints) {
      const res = await probeCommandOnPath(hint);
      if (res.found) {
        detectedBin = hint;
        detectedPath = res.resolved;
        break;
      }
    }
  }

  let cliSemver = '';
  if (vendorExeExists) {
    const npmPkg = await readJsonSafe(path.join(npmVendorDir, 'package.json'), null);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(npmPkg?.version));
    if (vMatch) cliSemver = vMatch[0];
  } else if (mimoBinExists) {
    const probe = await runQuickVersion(mimoBinOverride, ['--version'], 2000);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(probe.ok ? probe.versionText : '');
    if (vMatch) cliSemver = vMatch[0];
  } else if (nativeExeExists) {
    const probe = await runQuickVersion(nativeExe, ['--version'], 2000);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(probe.ok ? probe.versionText : '');
    if (vMatch) cliSemver = vMatch[0];
  }

  // Desktop App confirmation & local gateway check
  const confirmed = await readJsonSafe(path.join(appDataDir, 'xiaomi-last-confirmed.json'), null);
  const desktopLoggedIn = Boolean(confirmed && (safeText(confirmed.userId) || safeText(confirmed.displayName)));
  const desktopDisplayName = safeText(confirmed?.displayName);
  const desktopRegion = safeText(confirmed?.region);

  let gatewayReady = false;
  if (await fileExists(path.join(appDataDir, 'bin', 'mimo-agent-gateway.cmd'))) {
    const gw = await readJsonSafe(path.join(appDataDir, 'agent-gateway.json'), null);
    gatewayReady = Boolean(gw && Number(gw.port) > 0 && typeof gw.token === 'string' && gw.token.trim().length > 0);
  }

  // Live model catalog from Desktop model-catalog.json
  const catalogRaw = await readJsonSafe(path.join(appDataDir, 'model-catalog.json'), null);
  const liveModels = [];
  if (Array.isArray(catalogRaw?.models) && catalogRaw.models.length > 0) {
    const seen = new Set();
    const mapped = [];
    for (const m of catalogRaw.models) {
      if (!m || typeof m !== 'object') continue;
      const id = safeText(m.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);

      const modelType = safeText(m.modelType || 'TEXT').toUpperCase();
      const baseName = safeText(m.name || m.declaredName) || id;
      const ratio = Number(m.displayRatio);
      const inputs = Array.isArray(m?.extraInfo?.modalities?.input)
        ? m.extraInfo.modalities.input.map((x) => safeText(x).toLowerCase()).filter((x) => x && x !== 'text')
        : [];
      const metaTags = [];
      if (modelType && modelType !== 'TEXT') metaTags.push(modelType);
      if (Number.isFinite(ratio) && ratio > 0) metaTags.push(`${ratio}x`);
      if (inputs.length > 0) metaTags.push(inputs.join('/'));

      const reasoning = m?.extraInfo?.reasoning;
      const rawEfforts = Array.isArray(reasoning?.supportedEfforts)
        ? reasoning.supportedEfforts.map(safeText).filter(Boolean)
        : [];
      const supportedEfforts = rawEfforts.length > 0
        ? rawEfforts
        : (id.startsWith('mimo-v2.6') ? ['low', 'medium', 'high'] : []);
      const defaultReasoningLevel = safeText(reasoning?.defaultEffort)
        || (id.startsWith('mimo-v2.6') ? 'high' : '');

      const contextWindow = Number(m?.extraInfo?.limit?.context) || (modelType === 'TEXT' ? 1000000 : null);
      const maxOutputTokens = Number(m?.extraInfo?.limit?.output) || (modelType === 'TEXT' ? 131072 : null);

      const rank = id === 'mimo-v2.6-pro'
        ? 0
        : id === 'mimo-v2.6-flash'
          ? 1
          : id.startsWith('mimo-v2.6')
            ? 2
            : modelType === 'TEXT'
              ? 3
              : 4;

      mapped.push({
        rank,
        model: {
          id,
          label: metaTags.length > 0 ? `${baseName} (${metaTags.join(' • ')})` : baseName,
          isFree: false,
          modelType,
          contextWindow,
          maxOutputTokens,
          defaultReasoningLevel,
          supportedEfforts,
          visible: true,
        },
      });
    }
    mapped.sort((a, b) => a.rank - b.rank || a.model.id.localeCompare(b.model.id));
    for (const item of mapped) liveModels.push(item.model);
  }

  const models = liveModels.length > 0 ? liveModels : (Array.isArray(spec.models) ? spec.models : []);

  // Honest CLI / API auth detection (never treats PATH binary alone as authReady)
  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0
    ? spec.apiEnvHints
    : ['XIAOMI_MIMO_API_KEY', 'MIMO_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  let cliAuthFileReady = false;
  const authJson = await readJsonSafe(path.join(mimoDataDir, 'auth.json'), null);
  if (authJson && typeof authJson === 'object') {
    for (const [k, v] of Object.entries(authJson)) {
      if (/xiaomi|mimo/i.test(k) && hasNonEmptyCredentialValue(v)) {
        cliAuthFileReady = true;
        break;
      }
    }
  }

  const installed = Boolean(mimoBinExists || vendorExeExists || nativeExeExists || detectedBin);
  const authReady = Boolean(apiKeyDetected || cliAuthFileReady);
  const liveOnline = Boolean(desktopLoggedIn || authReady);
  const authStatus = authReady
    ? 'READY_CLI'
    : desktopLoggedIn
      ? (gatewayReady ? 'READY_IDE_GATEWAY' : 'READY_IDE_DESKTOP')
      : installed
        ? 'AUTH_REQUIRED'
        : 'NOT_INSTALLED';

  let cliVersion = 'not_on_path';
  if (desktopLoggedIn && cliSemver) {
    cliVersion = `Xiaomi MiMo Desktop (CLI ${cliSemver})`;
  } else if (cliSemver) {
    cliVersion = `MiMoCode CLI ${cliSemver}`;
  } else if (desktopLoggedIn) {
    cliVersion = 'Xiaomi MiMo Desktop';
  } else if (installed) {
    cliVersion = `${detectedBin || 'mimo'} on PATH`;
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['IDE', 'API', 'CLI'];
  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'medium', 'high'];

  return {
    providerId: spec.id || 'xiaomi-mimo',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: spec.executionMode || 'relay_workbench',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'IDE',
    leadWriteCapable: Boolean(spec.leadWriteCapable),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'Xiaomi MiMo AI',
    vendor: spec.vendor || 'xiaomi',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: liveModels.length > 0 ? 'xiaomi_mimo_desktop_catalog' : 'providers_catalog',
    defaultCommand: vendorExeExists ? 'mimo' : (nativeExeExists ? nativeExe : (spec.defaultCommand || 'mimo')),
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0 ? spec.defaultArgs : ['run', '--format', 'json'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--variant',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    desktopMeta: {
      loggedIn: desktopLoggedIn,
      displayName: desktopDisplayName,
      region: desktopRegion,
      gatewayReady,
      gatewayCmdPath: gatewayReady ? path.join(appDataDir, 'bin', 'mimo-agent-gateway.cmd') : '',
    },
    models,
  };
}
