import { safeFetch } from '../platform-adapters.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import {
  execFileAsync,
  fileExists,
  hasNonEmptyCredentialValue,
  probeCommandOnPath,
  runQuickVersion,
  safeText,
} from './shared.mjs';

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
    { id: 'kimi-code/k3.2-flash', label: 'K3.2 Flash (512K ctx)', isFree: false, contextWindow: 524288, defaultReasoningLevel: 'low', supportedEfforts: ['low', 'high', 'max'], visible: true },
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

const GROK_CLI_CACHE = new Map();
const GROK_CLI_CACHE_TTL_MS = 60_000;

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

  const modelsCache = await readJsonSafe(path.join(grokHome, 'models_cache.json'), null);
  let cliSemver = '';
  if (modelsCache?.grok_version) {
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

  const allowVersionProbe = Boolean(allowHostProbes || grokBinOverride);
  const needsVersionProbe = Boolean(allowVersionProbe && !cliSemver && detectedPath && !/\.(cmd|bat|ps1)$/i.test(detectedPath));
  const probeVer = async () => { if (!needsVersionProbe) return; const vp = await runQuickVersion(detectedPath, ['--version'], 2500); const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(vp.ok ? vp.versionText : ''); if (m) cliSemver = m[0]; };
  let cliLoggedIn = false;
  if (grokAuthOverride && typeof grokAuthOverride === 'object') { cliLoggedIn = Boolean(grokAuthOverride.loggedIn); await probeVer(); }
  else if (detectedPath && allowHostProbes) {
    const cacheKey = `grok:${detectedPath}`;
    const cached = !options?.forceRefresh ? GROK_CLI_CACHE.get(cacheKey) : null;
    if (cached && (Date.now() - cached.tsMs) < GROK_CLI_CACHE_TTL_MS) { cliLoggedIn = cached.loggedIn; if (!cliSemver && cached.cliSemver) cliSemver = cached.cliSemver; }
    else {
      const modelsPromise = execFileAsync(detectedPath, ['models'], { timeout: 3000, windowsHide: true })
        .then((res) => ({ ok: true, out: `${res?.stdout || ''}\n${res?.stderr || ''}` }), (err) => ({ ok: false, out: `${err?.stdout || ''}\n${err?.stderr || ''}` }));
      const [, modelsRes] = await Promise.all([probeVer(), modelsPromise]);
      const authDenied = /not authenticated|not signed in/i.test(modelsRes.out);
      cliLoggedIn = Boolean(modelsRes.ok && modelsRes.out.trim() && !authDenied);
      if (modelsRes.ok || authDenied) GROK_CLI_CACHE.set(cacheKey, { tsMs: Date.now(), loggedIn: cliLoggedIn, cliSemver });
    }
  } else { cliLoggedIn = fileTokenUnexpired; await probeVer(); }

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
        const res = await safeFetch('https://api.deepseek.com/models', {
          headers: { Authorization: `Bearer ${rawApiKey}` },
          allowedHosts: ['api.deepseek.com'],
          timeoutMs: 1500,
          maxResponseBytes: 512 * 1024,
          maxRetries: 0,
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
