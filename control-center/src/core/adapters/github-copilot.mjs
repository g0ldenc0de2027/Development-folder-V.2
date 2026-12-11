import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { safeText } from './provider-utils.mjs';

const COPILOT_RPC_CACHE = new Map();
const COPILOT_RPC_TTL_MS = 60 * 1000;

async function findWindowsCopilotLaunchers() {
  const candidates = [];
  // where.exe output may use a legacy code page and lose Unicode PATH characters.
  const directories = new Set((process.env.PATH || '').split(path.delimiter).map((entry) => entry.trim().replace(/^"(.*)"$/, '$1')));
  for (const directory of directories) {
    if (!path.isAbsolute(directory)) continue;
    for (const extension of ['.exe', '.cmd', '.bat']) {
      const file = path.join(directory, 'copilot' + extension);
      if ((await fs.stat(file).catch(() => null))?.isFile()) candidates.push(file);
    }
  }
  return candidates;
}

function isCopilotDirectExecutable(filePath) {
  return path.isAbsolute(filePath) && (process.platform !== 'win32' || /\.exe$/i.test(filePath));
}

async function probeCopilotHeadlessRpc(launchCmd, launchArgsPrefix = [], timeoutMs = 5500) {
  if (!isCopilotDirectExecutable(launchCmd)) return { ok: false, reason: 'COPILOT_RPC_UNSUPPORTED_LAUNCHER' };
  const cacheKey = `${launchCmd}::${launchArgsPrefix.join('|')}`;
  const cached = COPILOT_RPC_CACHE.get(cacheKey);
  if (cached && (Date.now() - cached.tsMs) < COPILOT_RPC_TTL_MS) {
    return cached.value;
  }

  const rpcArgs = [...launchArgsPrefix, '--headless', '--stdio', '--no-auto-update', '--log-level', 'none'];

  const value = await new Promise((resolve) => {
    let settled = false;
    let proc = null;
    let buf = Buffer.alloc(0);
    const responses = {};

    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        proc?.kill();
      } catch {}
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({
        ok: Boolean(responses[1]?.result || responses[2]?.result || responses[3]?.result),
        auth: responses[1]?.result || null,
        modelsPayload: responses[2]?.result || null,
        quota: responses[3]?.result || null,
        status: responses[4]?.result || null,
        partial: true,
      });
    }, timeoutMs);

    try {
      proc = spawn(launchCmd, rpcArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      finish({ ok: false, reason: err?.message || 'SPAWN_ERROR' });
      return;
    }

    const sendRpc = (id, method, params = {}) => {
      try {
        const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
        proc.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`);
      } catch {}
    };

    proc.on('error', (err) => {
      finish({ ok: false, reason: err?.message || 'PROC_ERROR' });
    });

    proc.on('exit', () => {
      if (!settled) {
        finish({
          ok: Boolean(responses[1]?.result || responses[2]?.result || responses[3]?.result),
          auth: responses[1]?.result || null,
          modelsPayload: responses[2]?.result || null,
          quota: responses[3]?.result || null,
          status: responses[4]?.result || null,
        });
      }
    });

    proc.stdout.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) break;
        const header = buf.slice(0, idx).toString('utf8');
        const m = /Content-Length:\s*(\d+)/i.exec(header);
        if (!m) {
          buf = buf.slice(idx + 4);
          continue;
        }
        const len = parseInt(m[1], 10);
        if (!Number.isFinite(len) || len < 0 || buf.length < idx + 4 + len) break;
        const body = buf.slice(idx + 4, idx + 4 + len).toString('utf8');
        buf = buf.slice(idx + 4 + len);
        try {
          const msg = JSON.parse(body);
          if (msg?.id) {
            responses[msg.id] = msg;
            if (msg.id === 1) {
              sendRpc(2, 'models.list', {});
              sendRpc(3, 'account.getQuota', {});
              sendRpc(4, 'status.get', {});
            } else if (responses[2] && responses[3] && responses[4]) {
              finish({
                ok: true,
                auth: responses[1]?.result || null,
                modelsPayload: responses[2]?.result || null,
                quota: responses[3]?.result || null,
                status: responses[4]?.result || null,
              });
              return;
            }
          }
        } catch {}
      }
    });

    sendRpc(1, 'auth.getStatus', {});
  });

  if (value?.ok) {
    COPILOT_RPC_CACHE.set(cacheKey, { tsMs: Date.now(), value });
  }
  return value;
}

async function readCopilotAccountMetadata(copilotHome) {
  const dbPath = path.join(copilotHome, 'data.db');
  if (!(await fileExists(dbPath))) return null;
  let db = null;
  try {
    const sqliteMod = await import('node:sqlite');
    if (typeof sqliteMod?.DatabaseSync !== 'function') return null;
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare('SELECT login, host, is_default, settings_json FROM accounts ORDER BY is_default DESC, updated_at DESC LIMIT 1')
      .get();
    if (!row) return null;
    let settings = {};
    try {
      settings = JSON.parse(row.settings_json || '{}') || {};
    } catch {
      settings = {};
    }
    return {
      login: safeText(row.login),
      host: safeText(row.host) || 'github.com',
      copilotAccess: Boolean(settings.copilotAccess),
      copilotAppEnabled: Boolean(settings.copilotAppEnabled),
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export async function discoverGitHubCopilotCatalog(spec = {}, options = {}) {
  const {
    copilotHomeOverride = '',
    copilotProgramsOverride = '',
    copilotBinOverride = '',
    copilotEnvOverride = null,
    copilotRpcOverride = null,
    workbuddyHomeOverride = '',
    workbuddyProgramsOverride = '',
    mimoAppDataOverride = '',
    mimoDataDirOverride = '',
    mimoBinOverride = '',
    qoderHomeOverride = '',
    qoderProgramsOverride = '',
    qoderBinOverride = '',
    qoderStatusOverride = null,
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
    || qoderHomeOverride
    || qoderProgramsOverride
    || qoderBinOverride
    || qoderStatusOverride
    || zcodeHomeOverride
    || zcodeProgramsOverride
    || zcodeBinOverride
    || kiroHomeOverride
    || kiroAppDataOverride
    || kiroProgramsOverride
    || kiroCliBinOverride,
  ) && !copilotHomeOverride && !copilotProgramsOverride && !copilotBinOverride && !copilotRpcOverride;

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

  const copilotHome = copilotHomeOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_copilot_home__')
      : path.join(os.homedir(), '.copilot')
  );
  const copilotPrograms = copilotProgramsOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_copilot_programs__')
      : path.join(localAppData, 'Programs', 'GitHub Copilot')
  );
  const envMap = copilotEnvOverride || (isolatedSandbox ? {} : process.env);
  const allowHostProbes = !isolatedSandbox && !copilotHomeOverride && !copilotProgramsOverride && !copilotBinOverride;

  const npmPkgDir = path.join(appDataRoot, 'npm', 'node_modules', '@github', 'copilot');

  const nativeStandaloneExe = path.join(localAppData, 'GitHubCopilotCLI', 'copilot.exe');

  let detectedBin = '';
  let detectedPath = '';
  let rpcLaunchCmd = '';
  let rpcLaunchArgsPrefix = [];
  let npmLoaderJs = '';

  if (copilotBinOverride && await fileExists(copilotBinOverride)) {
    detectedBin = path.basename(copilotBinOverride);
    detectedPath = copilotBinOverride;
    if (path.isAbsolute(copilotBinOverride) && /\.js$/i.test(copilotBinOverride)) {
      rpcLaunchCmd = process.execPath;
      rpcLaunchArgsPrefix = [copilotBinOverride];
    } else if (isCopilotDirectExecutable(copilotBinOverride)) {
      rpcLaunchCmd = copilotBinOverride;
    }
  } else if (allowHostProbes) {
    const pathCandidates = process.platform === 'win32'
      ? await findWindowsCopilotLaunchers()
      : [(await probeCommandOnPath('copilot')).resolved];
    const npmCandidates = [npmPkgDir];
    for (const launcher of pathCandidates) {
      if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(launcher)) {
        npmCandidates.push(path.join(path.dirname(launcher), 'node_modules', '@github', 'copilot'));
      }
    }
    for (const packageDir of new Set(npmCandidates)) {
      const candidate = path.join(packageDir, 'npm-loader.js');
      if ((await fs.stat(candidate).catch(() => null))?.isFile()) {
        npmLoaderJs = candidate;
        break;
      }
    }
    if (npmLoaderJs) {
      detectedPath = pathCandidates[0] || npmLoaderJs;
      rpcLaunchCmd = process.execPath;
      rpcLaunchArgsPrefix = [npmLoaderJs];
    } else {
      let nativePath = pathCandidates.find(isCopilotDirectExecutable) || '';
      if (!isCopilotDirectExecutable(nativePath) && await fileExists(nativeStandaloneExe)) {
        nativePath = nativeStandaloneExe;
      }
      if (isCopilotDirectExecutable(nativePath)) rpcLaunchCmd = nativePath;
      detectedPath = rpcLaunchCmd || pathCandidates[0] || '';
    }
    detectedBin = detectedPath === nativeStandaloneExe ? 'copilot.exe' : 'copilot';
  }
  const rpcDiagnostic = detectedPath && !rpcLaunchCmd ? 'COPILOT_RPC_UNSUPPORTED_LAUNCHER' : '';

  let cliSemver = '';
  if (npmLoaderJs) {
    const npmPkg = await readJsonSafe(path.join(path.dirname(npmLoaderJs), 'package.json'), null);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(npmPkg?.version));
    if (vMatch) cliSemver = vMatch[0];
  } else if (copilotBinOverride && rpcLaunchCmd) {
    const probe = await runQuickVersion(rpcLaunchCmd, [...rpcLaunchArgsPrefix, '--version'], 2500);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(probe.ok ? probe.versionText : '');
    if (vMatch) cliSemver = vMatch[0];
  }

  const [desktopInstalled, dbAccount, liveRpc] = await Promise.all([
    fileExists(copilotPrograms),
    readCopilotAccountMetadata(copilotHome),
    copilotRpcOverride
      ? Promise.resolve(copilotRpcOverride)
      : (allowHostProbes && rpcLaunchCmd && !copilotRpcOverride
          ? probeCopilotHeadlessRpc(rpcLaunchCmd, rpcLaunchArgsPrefix, 5500)
          : Promise.resolve({ ok: false })),
  ]);

  if (!cliSemver && liveRpc?.status?.version) {
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(liveRpc.status.version));
    if (vMatch) cliSemver = vMatch[0];
  } else if (!cliSemver && rpcLaunchCmd && allowHostProbes) {
    const probe = await runQuickVersion(rpcLaunchCmd, [...rpcLaunchArgsPrefix, '--version'], 2500);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(probe.ok ? probe.versionText : '');
    if (vMatch) cliSemver = vMatch[0];
  }

  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0
    ? spec.apiEnvHints
    : ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_TOKEN'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  const rpcAuthenticated = Boolean(liveRpc?.auth?.isAuthenticated);
  const cliAuthReady = Boolean(rpcAuthenticated || apiKeyDetected || dbAccount?.copilotAccess);
  const cliInstalled = Boolean(detectedPath);
  const installed = Boolean(cliInstalled || desktopInstalled);
  const authReady = Boolean(cliInstalled && cliAuthReady);
  const liveOnline = Boolean(authReady || (desktopInstalled && dbAccount?.copilotAccess));
  const authStatus = authReady
    ? 'READY_CLI'
    : (desktopInstalled && dbAccount?.copilotAccess)
      ? 'READY_IDE_DESKTOP'
      : cliInstalled
        ? (rpcDiagnostic ? 'RPC_UNAVAILABLE' : 'AUTH_REQUIRED')
        : 'NOT_INSTALLED';

  let cliVersion = 'not_on_path';
  if (cliSemver && desktopInstalled) {
    cliVersion = `GitHub Copilot Desktop (CLI ${cliSemver})`;
  } else if (cliSemver) {
    cliVersion = `GitHub Copilot CLI ${cliSemver}`;
  } else if (desktopInstalled) {
    cliVersion = 'GitHub Copilot Desktop';
  } else if (cliInstalled) {
    cliVersion = `${detectedBin || 'copilot'} on PATH`;
  }

  // Quota & plan normalization
  const snapshots = liveRpc?.quota?.quotaSnapshots || {};
  const chatQ = snapshots.chat || null;
  const complQ = snapshots.completions || null;
  const premQ = snapshots.premium_interactions || null;
  const isFreePlan = Boolean(
    premQ && !premQ.isUnlimitedEntitlement && Number(premQ.entitlementRequests || 0) === 0 && !premQ.hasQuota,
  );
  const planTier = premQ
    ? (isFreePlan ? 'Copilot Free' : (premQ.isUnlimitedEntitlement ? 'Copilot Unlimited' : 'Copilot Pro/Business'))
    : (dbAccount?.copilotAccess ? 'Copilot' : 'Copilot');

  const rawLowestPct = chatQ?.hasQuota && typeof chatQ.remainingPercentage === 'number'
    ? chatQ.remainingPercentage
    : (premQ?.hasQuota && typeof premQ.remainingPercentage === 'number' ? premQ.remainingPercentage : null);
  const lowestQuotaPercent = typeof rawLowestPct === 'number' && Number.isFinite(rawLowestPct)
    ? Math.round(rawLowestPct * 10) / 10
    : null;
  const resetDate = chatQ?.resetDate || premQ?.resetDate || complQ?.resetDate || null;
  const quota = chatQ || complQ || premQ
    ? {
        planTier,
        isFreePlan,
        lowestQuotaPercent,
        resetTime: resetDate,
        chat: chatQ,
        completions: complQ,
        premiumInteractions: premQ,
        source: 'copilot_headless_rpc',
      }
    : null;

  const quotaInfo = typeof lowestQuotaPercent === 'number'
    ? { remainingPercent: lowestQuotaPercent, resetTime: resetDate }
    : null;

  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

  // Live models construction (Auto Fusion + any explicit RPC models)
  const models = [];
  const seenModelIds = new Set();
  const pushModel = (m) => {
    if (!m?.id || seenModelIds.has(m.id)) return;
    seenModelIds.add(m.id);
    models.push(m);
  };

  if (liveRpc?.modelsPayload) {
    const autoFree = Boolean(isFreePlan || !premQ?.hasQuota);
    pushModel({
      id: 'auto',
      label: autoFree
        ? 'Auto / Copilot Fusion Standard (Free • 0x)'
        : 'Auto / Copilot Fusion (Smart Routing)',
      isFree: autoFree,
      contextWindow: 200000,
      defaultReasoningLevel: '',
      supportedEfforts: [],
      quotaInfo,
      visible: true,
    });
    for (const rm of Array.isArray(liveRpc.modelsPayload.models) ? liveRpc.modelsPayload.models : []) {
      const id = safeText(rm?.id || rm?.name);
      if (!id) continue;
      const mult = Number(rm?.billing?.multiplier);
      const isFreeModel = rm?.billing?.is_free === true || mult === 0;
      const baseName = safeText(rm?.name) || id;
      const multTag = Number.isFinite(mult) ? `${mult}x` : '';
      const efforts = Array.isArray(rm?.supported_reasoning_efforts) && rm.supported_reasoning_efforts.length > 0
        ? rm.supported_reasoning_efforts.map(safeText).filter(Boolean)
        : (rm?.capabilities?.supports?.reasoning_effort ? defaultEfforts : []);
      const defaultEffort = safeText(rm?.default_reasoning_effort) || (efforts.includes('medium') ? 'medium' : '');
      const ctx = Number(rm?.capabilities?.limits?.max_context_window_tokens || rm?.contextWindow || 0) || 200000;
      pushModel({
        id,
        label: isFreeModel
          ? `${baseName} (Free • ${multTag || '0x'})`
          : (multTag ? `${baseName} (${multTag})` : baseName),
        isFree: isFreeModel,
        contextWindow: ctx,
        defaultReasoningLevel: defaultEffort,
        supportedEfforts: efforts,
        quotaInfo,
        visible: rm?.policy?.state !== 'disabled',
      });
    }
  }

  if (models.length === 0) {
    const specModels = Array.isArray(spec.models) && spec.models.length > 0
      ? spec.models
      : [
          {
            id: 'auto',
            label: 'Auto / Copilot Fusion Standard (Free • 0x)',
            isFree: true,
            contextWindow: 200000,
            defaultReasoningLevel: '',
            supportedEfforts: [],
            visible: true,
          },
        ];
    for (const sm of specModels) {
      pushModel(quotaInfo ? { ...sm, quotaInfo } : sm);
    }
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['CLI', 'IDE', 'API'];

  return {
    providerId: spec.id || 'github-copilot',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'CLI',
    leadWriteCapable: Boolean(spec.leadWriteCapable ?? true),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'GitHub Copilot',
    vendor: spec.vendor || 'github',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: liveRpc?.ok ? 'copilot_headless_rpc' : (dbAccount ? 'copilot_local_db' : 'providers_catalog'),
    defaultCommand: spec.defaultCommand || 'copilot',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['-p', '--output-format', 'json', '--silent', '--no-auto-update'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--reasoning-effort',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    quota,
    copilotMeta: {
      login: safeText(liveRpc?.auth?.login || dbAccount?.login),
      authType: safeText(liveRpc?.auth?.authType || (dbAccount ? 'github_oauth' : '')),
      host: safeText(liveRpc?.auth?.host || dbAccount?.host || 'https://github.com'),
      rpcDiagnostic,
      desktopInstalled,
      planTier,
    },
    models,
  };
}
