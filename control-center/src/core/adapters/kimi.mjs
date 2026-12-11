import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { hasNonEmptyCredentialValue, safeText } from './provider-utils.mjs';

function parseKimiConfigToml(tomlText = '') {
  const txt = String(tomlText || '');
  const defMatch = /^default_model\s*=\s*["']([^"']+)["']/m.exec(txt);
  const oauthKeyMatch = /^key\s*=\s*["']([^"']+)["']/m.exec(txt);
  const oauthHostMatch = /^oauth_host\s*=\s*["']([^"']+)["']/m.exec(txt);

  const models = [];
  const headerRe = /^\[models\."([^"]+)"\]\s*$/gm;
  const matches = [...txt.matchAll(headerRe)];
  for (let i = 0; i < matches.length; i += 1) {
    const id = safeText(matches[i][1]);
    if (!id) continue;
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : txt.length;
    const sec = txt.slice(start, end);
    const dispMatch = /^display_name\s*=\s*["']([^"']+)["']/m.exec(sec);
    const ctxMatch = /^max_context_size\s*=\s*(\d+)/m.exec(sec);
    const ctxWin = Number(ctxMatch?.[1] || 262144) || 262144;
    const rawName = safeText(dispMatch?.[1]) || id;
    const ctxLabel = ctxWin >= 1000000 ? '1M ctx' : `${Math.round(ctxWin / 1024)}K ctx`;
    models.push({
      id,
      label: rawName.includes('ctx') ? rawName : `${rawName} (${ctxLabel})`,
      isFree: false,
      contextWindow: ctxWin,
      defaultReasoningLevel: '',
      supportedEfforts: [],
      visible: true,
    });
  }

  return {
    defaultModel: safeText(defMatch?.[1]),
    oauthKey: safeText(oauthKeyMatch?.[1]),
    oauthHost: safeText(oauthHostMatch?.[1]),
    models,
  };
}

async function scanKimiRecentQuotaState(kimiHome, nowMs) {
  const sessionsRoot = path.join(kimiHome, 'sessions');
  const logFiles = [];
  const wireFiles = [];
  async function walk(dir, depth = 0) {
    if (depth > 4) return;
    let items = [];
    try { items = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(dir, it.name);
      if (it.isDirectory()) {
        await walk(p, depth + 1);
      } else if (it.name === 'kimi-code.log') {
        try {
          const st = await fs.stat(p);
          logFiles.push({ p, mtimeMs: st.mtimeMs });
        } catch {}
      } else if (it.name === 'wire.jsonl') {
        try {
          const st = await fs.stat(p);
          wireFiles.push({ p, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
  }
  await walk(sessionsRoot);
  logFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  wireFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let latestQuotaExhaustedMs = 0;
  let latestSuccessMs = 0;

  for (const lf of logFiles.slice(0, 12)) {
    if ((nowMs - lf.mtimeMs) > 24 * 3600_000) continue;
    try {
      const raw = await fs.readFile(lf.p, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        if (!/quota_exhausted|statusCode=429|monthly usage limit/i.test(line)) continue;
        const tsMatch = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/.exec(line);
        const ms = tsMatch ? Date.parse(tsMatch[1]) : lf.mtimeMs;
        if (Number.isFinite(ms) && ms > latestQuotaExhaustedMs) latestQuotaExhaustedMs = ms;
      }
    } catch {}
  }

  for (const wf of wireFiles.slice(0, 12)) {
    if ((nowMs - wf.mtimeMs) > 24 * 3600_000) continue;
    try {
      const raw = await fs.readFile(wf.p, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        if (!/"type":"turn\.ended"/.test(line) || !/"reason":"completed"/.test(line)) continue;
        try {
          const obj = JSON.parse(line);
          const ms = Number(obj?.time || wf.mtimeMs);
          if (Number.isFinite(ms) && ms > latestSuccessMs) latestSuccessMs = ms;
        } catch {}
      }
    } catch {}
  }

  const quotaExhausted = Boolean(
    latestQuotaExhaustedMs > 0
    && latestQuotaExhaustedMs > latestSuccessMs
    && (nowMs - latestQuotaExhaustedMs) < 24 * 3600_000,
  );
  return { quotaExhausted, latestQuotaExhaustedMs };
}

/**
 * Discovers Kimi Code (`kimi` CLI v2.9+ + Kimi Desktop + OAuth + config.toml models + 429 quota state).
 */
export async function discoverKimiCatalog(spec = {}, options = {}) {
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
    kimiEnvOverride = null,
    kimiNowMsOverride = null,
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
    || minimaxCliBinOverride,
  ) && !kimiHomeOverride && !kimiDesktopAppDataOverride && !kimiProgramsOverride && !kimiBinOverride;

  const nowMs = Number.isFinite(Number(kimiNowMsOverride)) ? Number(kimiNowMsOverride) : Date.now();
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

  const kimiHome = kimiHomeOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_kimi_home__') : path.join(os.homedir(), '.kimi-code')
  );
  const kimiDesktopAppData = kimiDesktopAppDataOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_kimi_desktop__') : path.join(appDataRoot, 'kimi-desktop')
  );
  const kimiProgramsRoot = kimiProgramsOverride || (
    isolatedSandbox ? path.join(os.tmpdir(), '__missing_kimi_programs__') : path.join(localAppData, 'Programs')
  );
  const envMap = kimiEnvOverride || (isolatedSandbox ? {} : process.env);
  const allowHostProbes = !isolatedSandbox
    && !kimiHomeOverride
    && !kimiDesktopAppDataOverride
    && !kimiProgramsOverride
    && !kimiBinOverride;

  let detectedBin = '';
  let detectedPath = '';
  let cliSemver = '';

  if (kimiBinOverride && await fileExists(kimiBinOverride)) {
    detectedBin = path.basename(kimiBinOverride);
    detectedPath = kimiBinOverride;
    if (!/\.(cmd|bat|ps1)$/i.test(detectedPath)) {
      const vProbe = await runQuickVersion(detectedPath, ['--version'], 2000);
      const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(vProbe.ok ? vProbe.versionText : '');
      if (m) cliSemver = m[0];
    }
  } else if (allowHostProbes) {
    const npmBin = path.join(appDataRoot, 'npm', process.platform === 'win32' ? 'kimi.cmd' : 'kimi');
    const npmPkg = await readJsonSafe(path.join(appDataRoot, 'npm', 'node_modules', '@moonshot-ai', 'kimi-code', 'package.json'), null);
    if (await fileExists(npmBin)) {
      detectedBin = 'kimi';
      detectedPath = npmBin;
      const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(npmPkg?.version));
      if (m) cliSemver = m[0];
    } else {
      const pathProbe = await probeCommandOnPath('kimi');
      if (pathProbe.found) {
        detectedBin = 'kimi';
        detectedPath = pathProbe.resolved;
      }
    }
  }

  const kimiCodeDesktopExe = await fileExists(path.join(kimiProgramsRoot, 'Kimi Code', 'Kimi Code.exe'));
  const kimiDesktopExe = await fileExists(path.join(kimiProgramsRoot, 'kimi-desktop', 'Kimi.exe'));
  const sentinel = await readJsonSafe(path.join(kimiDesktopAppData, '.launch-sentinel.json'), null);
  const desktopVersion = safeText(sentinel?.appVersion);
  const desktopInstalled = Boolean(kimiCodeDesktopExe || kimiDesktopExe || desktopVersion);

  let tomlParsed = { defaultModel: 'kimi-code/kimi-for-coding', oauthKey: '', oauthHost: '', models: [] };
  try {
    const tomlRaw = await fs.readFile(path.join(kimiHome, 'config.toml'), 'utf8');
    tomlParsed = parseKimiConfigToml(tomlRaw);
  } catch {}

  // Validate OAuth tokens cleanly (NEVER expose secret values!)
  let oauthAuthenticated = false;
  const credsDir = path.join(kimiHome, 'credentials');
  try {
    const keyBase = tomlParsed.oauthKey ? `${path.basename(tomlParsed.oauthKey)}.json` : '';
    const candidateFiles = [];
    if (keyBase) candidateFiles.push(path.join(credsDir, keyBase));
    const entries = await fs.readdir(credsDir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.json')) candidateFiles.push(path.join(credsDir, e.name));
    }
    for (const cp of candidateFiles) {
      const cred = await readJsonSafe(cp, null);
      if (cred && (hasNonEmptyCredentialValue(cred.refresh_token) || hasNonEmptyCredentialValue(cred.access_token))) {
        oauthAuthenticated = true;
        break;
      }
    }
  } catch {}

  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0
    ? spec.apiEnvHints
    : ['MOONSHOT_API_KEY', 'KIMI_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  const quotaState = (oauthAuthenticated || apiKeyDetected)
    ? await scanKimiRecentQuotaState(kimiHome, nowMs)
    : { quotaExhausted: false, latestQuotaExhaustedMs: 0 };

  const cliInstalled = Boolean(detectedPath);
  const installed = Boolean(cliInstalled || desktopInstalled);
  const authReady = Boolean(cliInstalled && (oauthAuthenticated || apiKeyDetected));
  const liveOnline = Boolean(authReady || desktopInstalled);
  const authStatus = authReady
    ? 'READY_CLI'
    : desktopInstalled
      ? 'READY_IDE_DESKTOP'
      : installed
        ? 'AUTH_REQUIRED'
        : 'NOT_INSTALLED';

  const cliVersion = cliSemver
    ? `Kimi Code (CLI ${cliSemver})`
    : cliInstalled
      ? `${detectedBin} on PATH`
      : desktopVersion
        ? `Kimi Desktop ${desktopVersion}`
        : 'not_on_path';

  const fallbackModels = [
    { id: 'kimi-code/kimi-for-coding', label: 'K2.8 Preview (1M ctx)', isFree: false, contextWindow: 1048576, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'kimi-code/k3', label: 'Kimi K3 (1M ctx)', isFree: false, contextWindow: 1048576, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'kimi-code/k3.1-pro', label: 'Kimi K3.1 Pro (1M ctx)', isFree: false, contextWindow: 1048576, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'kimi-code/k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed 2x (1M ctx)', isFree: false, contextWindow: 1048576, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'kimi-code/k3-256k', label: 'Kimi K3-256k (256K ctx)', isFree: false, contextWindow: 262144, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
    { id: 'kimi-code/kimi-for-coding-highspeed', label: 'K2.7 Code Highspeed (256K ctx)', isFree: false, contextWindow: 262144, defaultReasoningLevel: '', supportedEfforts: [], visible: true },
  ];
  const models = tomlParsed.models.length > 0 ? tomlParsed.models : fallbackModels;

  let quota = null;
  if (oauthAuthenticated || apiKeyDetected) {
    const rateLimited = Boolean(quotaState.quotaExhausted && !apiKeyDetected);
    quota = {
      planTier: apiKeyDetected ? 'Moonshot API Key' : 'Kimi Plus (OAuth)',
      isFreePlan: false,
      rateLimited,
      quotaExhausted: rateLimited,
      lowestQuotaPercent: rateLimited ? 0 : 100,
      resetTime: null,
      reason: rateLimited ? 'Месячный лимит Kimi Code (429 quota_exhausted) исчерпан до следующего цикла' : '',
      source: rateLimited ? 'kimi_session_log_429' : (apiKeyDetected ? 'kimi_api_env' : 'kimi_oauth_state'),
    };
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['CLI', 'API', 'IDE'];

  return {
    providerId: spec.id || 'kimi',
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
    displayName: spec.displayName || 'Kimi',
    vendor: spec.vendor || 'moonshot',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: installed ? 'kimi_cli_and_desktop' : 'providers_catalog',
    defaultCommand: detectedPath || spec.defaultCommand || 'kimi',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['--auto', '--output-format', 'stream-json', '-p'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '',
    supportsEffort: false,
    supportedEfforts: [],
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    quota,
    kimiMeta: {
      cliSemver,
      desktopVersion,
      kimiCodeDesktopInstalled: kimiCodeDesktopExe,
      kimiDesktopInstalled: kimiDesktopExe,
      oauthAuthenticated,
      defaultModel: tomlParsed.defaultModel || 'kimi-code/kimi-for-coding',
      quotaExhausted: Boolean(quota?.quotaExhausted),
      quotaResetUrl: 'https://www.kimi.com/settings/subscription?tab=quota',
      cliPath: detectedPath,
    },
    models,
  };
}
