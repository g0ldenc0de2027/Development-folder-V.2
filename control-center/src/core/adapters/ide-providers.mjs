import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafe } from '../config-store.mjs';
import {
  compareSemverDesc,
  execFileAsync,
  fileExists,
  hasNonEmptyCredentialValue,
  isSafeVersionSegment,
  probeCommandOnPath,
  runQuickVersion,
  safeText,
} from './shared.mjs';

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

const COPILOT_RPC_CACHE = new Map();
const COPILOT_RPC_TTL_MS = 60 * 1000;

async function probeCopilotHeadlessRpc(launchCmd, launchArgsPrefix = [], timeoutMs = 5500) {
  if (!launchCmd) return { ok: false, reason: 'NO_BINARY' };
  const cacheKey = `${launchCmd}::${launchArgsPrefix.join('|')}`;
  const cached = COPILOT_RPC_CACHE.get(cacheKey);
  if (cached && (Date.now() - cached.tsMs) < COPILOT_RPC_TTL_MS) {
    return cached.value;
  }

  const rpcArgs = [...launchArgsPrefix, '--headless', '--stdio', '--no-auto-update', '--log-level', 'none'];
  const useCmdWrapper = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(launchCmd);
  const spawnCmd = useCmdWrapper ? (process.env.ComSpec || 'cmd.exe') : launchCmd;
  const spawnArgs = useCmdWrapper ? ['/d', '/s', '/c', launchCmd, ...rpcArgs] : rpcArgs;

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
      proc = spawn(spawnCmd, spawnArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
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
  const npmLoaderJs = path.join(npmPkgDir, 'npm-loader.js');
  const nativeStandaloneExe = path.join(localAppData, 'GitHubCopilotCLI', 'copilot.exe');

  let detectedBin = '';
  let detectedPath = '';
  let rpcLaunchCmd = '';
  let rpcLaunchArgsPrefix = [];
  let npmLoaderExists = false;

  if (copilotBinOverride && await fileExists(copilotBinOverride)) {
    detectedBin = path.basename(copilotBinOverride);
    detectedPath = copilotBinOverride;
    if (/\.js$/i.test(copilotBinOverride)) {
      rpcLaunchCmd = process.execPath;
      rpcLaunchArgsPrefix = [copilotBinOverride];
    } else {
      rpcLaunchCmd = copilotBinOverride;
    }
  } else if (allowHostProbes) {
    npmLoaderExists = await fileExists(npmLoaderJs);
    const pathProbe = await probeCommandOnPath('copilot');
    if (npmLoaderExists) {
      detectedBin = 'copilot';
      detectedPath = pathProbe.found ? pathProbe.resolved : npmLoaderJs;
      rpcLaunchCmd = process.execPath;
      rpcLaunchArgsPrefix = [npmLoaderJs];
    } else if (pathProbe.found) {
      detectedBin = 'copilot';
      detectedPath = pathProbe.resolved;
      rpcLaunchCmd = pathProbe.resolved;
    } else if (await fileExists(nativeStandaloneExe)) {
      detectedBin = 'copilot.exe';
      detectedPath = nativeStandaloneExe;
      rpcLaunchCmd = nativeStandaloneExe;
    }
  }

  let cliSemver = '';
  if (npmLoaderExists) {
    const npmPkg = await readJsonSafe(path.join(npmPkgDir, 'package.json'), null);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(safeText(npmPkg?.version));
    if (vMatch) cliSemver = vMatch[0];
  } else if (copilotBinOverride && detectedPath) {
    const probe = await runQuickVersion(rpcLaunchCmd || detectedPath, [...rpcLaunchArgsPrefix, '--version'], 2500);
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
  } else if (!cliSemver && detectedPath && allowHostProbes) {
    const vTarget = process.platform === 'win32' && !/\.exe$/i.test(detectedPath) && npmLoaderExists ? process.execPath : detectedPath;
    const vArgs = vTarget === process.execPath ? [npmLoaderJs, '--version'] : ['--version'];
    const probe = await runQuickVersion(vTarget, vArgs, 2500);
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
        ? 'AUTH_REQUIRED'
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
      desktopInstalled,
      planTier,
    },
    models,
  };
}

function mapZCodePlanTier(providerId = '') {
  const pid = safeText(providerId).toLowerCase();
  if (pid.includes('individual-coding-plan') || pid.includes('zai-coding-plan')) return 'Z.AI Individual Coding Plan';
  if (pid.includes('team-coding-plan')) return 'Z.AI Team Coding Plan';
  if (pid.includes('start-plan')) return 'Z.AI Start Plan (Free)';
  if (pid.includes('offpeak')) return 'Z.AI Idle Plan';
  if (pid.includes('bigmodel')) return 'BigModel Coding Plan';
  return 'Z.AI Coding Plan';
}

function parseZCodeResetTimeMs(errorMessage = '') {
  const m = /reset at\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/i.exec(String(errorMessage || ''));
  if (!m) return null;
  const parsed = Date.parse(m[1].replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : null;
}

async function readZCodeSqliteQuotaState(zcodeHome, nowMs = Date.now()) {
  const dbPath = path.join(zcodeHome, 'cli', 'db', 'db.sqlite');
  if (!(await fileExists(dbPath))) return null;
  let db = null;
  try {
    const sqliteMod = await import('node:sqlite');
    if (typeof sqliteMod?.DatabaseSync !== 'function') return null;
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    const lastCompleted = db
      .prepare("SELECT provider_id, model_id, started_at FROM model_usage WHERE status = 'completed' ORDER BY started_at DESC LIMIT 1")
      .get();
    const latestRow = db
      .prepare('SELECT provider_id, model_id, status, error_type, error_message, started_at FROM model_usage ORDER BY started_at DESC LIMIT 1')
      .get();
    return { lastCompleted, latestRow, nowMs };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export async function discoverZCodeCatalog(spec = {}, options = {}) {
  const {
    zcodeHomeOverride = '',
    zcodeProgramsOverride = '',
    zcodeBinOverride = '',
    zcodeEnvOverride = null,
    zcodeNowMsOverride = null,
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
    || copilotHomeOverride
    || copilotProgramsOverride
    || copilotBinOverride
    || copilotRpcOverride
    || kiroHomeOverride
    || kiroAppDataOverride
    || kiroProgramsOverride
    || kiroCliBinOverride,
  ) && !zcodeHomeOverride && !zcodeProgramsOverride && !zcodeBinOverride && !zcodeNowMsOverride;

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const zcodeHome = zcodeHomeOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_zcode_home__')
      : path.join(os.homedir(), '.zcode')
  );
  const zcodePrograms = zcodeProgramsOverride || (
    isolatedSandbox
      ? path.join(os.tmpdir(), '__missing_zcode_programs__')
      : path.join(localAppData, 'Programs', 'ZCode')
  );
  const envMap = zcodeEnvOverride || (isolatedSandbox ? {} : process.env);
  const allowHostProbes = !isolatedSandbox && !zcodeHomeOverride && !zcodeProgramsOverride && !zcodeBinOverride;
  const nowMs = Number.isFinite(zcodeNowMsOverride) ? zcodeNowMsOverride : Date.now();

  const bundledCliJs = path.join(zcodePrograms, 'resources', 'glm', 'zcode.cjs');
  const builtinConfigPath = path.join(zcodePrograms, 'resources', 'config', 'provider', 'zcode-builtin.json');
  const desktopExe = path.join(zcodePrograms, 'ZCode.exe');
  const pluginWrapperJs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'zcode-cli.mjs');

  let detectedBin = '';
  let detectedPath = '';
  let cliLaunchTarget = '';
  let cliUsesNode = false;

  if (zcodeBinOverride && await fileExists(zcodeBinOverride)) {
    detectedBin = path.basename(zcodeBinOverride);
    detectedPath = zcodeBinOverride;
    cliLaunchTarget = zcodeBinOverride;
    cliUsesNode = /\.(?:cjs|mjs|js)$/i.test(zcodeBinOverride);
  } else if (await fileExists(bundledCliJs)) {
    detectedBin = 'zcode.cjs';
    detectedPath = bundledCliJs;
    cliLaunchTarget = bundledCliJs;
    cliUsesNode = true;
  } else if (allowHostProbes) {
    const pathProbe = await probeCommandOnPath('zcode');
    if (pathProbe.found) {
      detectedBin = 'zcode';
      detectedPath = pathProbe.resolved;
      cliLaunchTarget = pathProbe.resolved;
    }
  }

  let cliSemver = '';
  if (cliLaunchTarget) {
    const vCmd = cliUsesNode ? process.execPath : cliLaunchTarget;
    const vArgs = cliUsesNode ? [cliLaunchTarget, '--version'] : ['--version'];
    const probe = await runQuickVersion(vCmd, vArgs, 2500);
    const vMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(probe.ok ? probe.versionText : '');
    if (vMatch) cliSemver = vMatch[0];
  }

  const [desktopInstalled, wrapperExists, credsJson, settingJson, v2ConfigJson, builtinJson, sqliteState] = await Promise.all([
    fileExists(desktopExe),
    fileExists(pluginWrapperJs),
    readJsonSafe(path.join(zcodeHome, 'v2', 'credentials.json'), null),
    readJsonSafe(path.join(zcodeHome, 'v2', 'setting.json'), null),
    readJsonSafe(path.join(zcodeHome, 'v2', 'config.json'), null),
    readJsonSafe(builtinConfigPath, null),
    readZCodeSqliteQuotaState(zcodeHome, nowMs),
  ]);

  let desktopVersion = '';
  try {
    const rtDir = path.join(zcodeHome, 'v2', 'runtime', 'provider', 'windows-x86_64');
    const entries = await fs.readdir(rtDir, { withFileTypes: true });
    const vers = entries.filter((e) => e.isDirectory() && isSafeVersionSegment(e.name)).map((e) => e.name).sort(compareSemverDesc);
    if (vers.length > 0 && (desktopInstalled || !zcodeProgramsOverride)) {
      desktopVersion = vers[0];
    }
  } catch {}

  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0
    ? spec.apiEnvHints
    : ['ZAI_API_KEY', 'ZCODE_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(envMap?.[envName]));

  let oauthDetected = false;
  if (credsJson && typeof credsJson === 'object') {
    for (const [k, v] of Object.entries(credsJson)) {
      if (/(?:oauth:zai:access_token|zcodejwttoken|coding-plan.*api-key)/i.test(k) && typeof v === 'string' && v.trim().length > 0) {
        oauthDetected = true;
        break;
      }
    }
  }

  const cliInstalled = Boolean(detectedPath);
  const installed = Boolean(cliInstalled || desktopInstalled);
  const authReady = Boolean(cliInstalled && (apiKeyDetected || oauthDetected));
  const liveOnline = Boolean(authReady || (desktopInstalled && oauthDetected));
  const authStatus = authReady
    ? 'READY_CLI'
    : (desktopInstalled && oauthDetected)
      ? 'READY_IDE_DESKTOP'
      : installed
        ? 'AUTH_REQUIRED'
        : 'NOT_INSTALLED';

  let cliVersion = 'not_on_path';
  if (desktopVersion && cliSemver) {
    cliVersion = `ZCode ${desktopVersion} (CLI ${cliSemver})`;
  } else if (cliSemver) {
    cliVersion = `ZCode CLI ${cliSemver}`;
  } else if (desktopVersion) {
    cliVersion = `ZCode Desktop ${desktopVersion}`;
  } else if (installed) {
    cliVersion = detectedBin || 'ZCode Desktop';
  }

  // Quota & rate limit evaluation from ~/.zcode/cli/db/db.sqlite
  const activeProviderId = safeText(
    sqliteState?.latestRow?.provider_id
    || sqliteState?.lastCompleted?.provider_id
    || settingJson?.modelProviderFamilySelectedKeys?.zai,
  );
  const planTier = mapZCodePlanTier(activeProviderId);
  let rateLimited = false;
  let resetTime = null;
  let limitMessage = '';
  const latest = sqliteState?.latestRow;
  const lastDoneAt = Number(sqliteState?.lastCompleted?.started_at || 0);
  if (latest?.status === 'error' && latest?.error_type === 'rate_limited' && Number(latest?.started_at || 0) >= lastDoneAt) {
    const parsedResetMs = parseZCodeResetTimeMs(latest.error_message);
    if (parsedResetMs && parsedResetMs > nowMs) {
      rateLimited = true;
      resetTime = new Date(parsedResetMs).toISOString();
      limitMessage = safeText(latest.error_message).slice(0, 180);
    }
  }
  const hasQuotaContext = Boolean(oauthDetected || sqliteState?.lastCompleted || rateLimited);
  const lowestQuotaPercent = hasQuotaContext ? (rateLimited ? 0 : 100) : null;
  const quota = hasQuotaContext
    ? {
        planTier,
        rateLimited,
        lowestQuotaPercent,
        resetTime,
        limitMessage,
        source: 'zcode_cli_sqlite',
      }
    : null;
  const quotaInfo = typeof lowestQuotaPercent === 'number'
    ? { remainingPercent: lowestQuotaPercent, resetTime }
    : null;

  // Dynamic model catalog merged from zcode-builtin.json & v2/config.json
  const v2Models = new Map();
  for (const [pid, prov] of Object.entries(v2ConfigJson?.provider || {})) {
    if (!/zai|bigmodel|start-plan|coding-plan/i.test(pid)) continue;
    for (const [mid, mSpec] of Object.entries(prov?.models || {})) {
      if (!v2Models.has(mid)) {
        v2Models.set(mid, { pid, mSpec });
      }
    }
  }
  const builtinRuleIds = [];
  for (const rule of Array.isArray(builtinJson?.config?.providerConfigRules?.providerRules) ? builtinJson.config.providerConfigRules.providerRules : []) {
    if (/zai-(?:individual|team|start)/i.test(safeText(rule?.providerId))) {
      for (const mid of Array.isArray(rule?.config?.builtinModelIds) ? rule.config.builtinModelIds : []) {
        const cleanMid = safeText(mid);
        if (cleanMid && !builtinRuleIds.includes(cleanMid)) builtinRuleIds.push(cleanMid);
      }
    }
  }

  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'high', 'max'];

  const builtInSpecs = {
    'GLM-5.3-Flash': { label: 'GLM-5.3-Flash (Coding Plan • 1M ctx)', isFree: false, ctx: 1000000, defaultEffort: 'high', efforts: ['low', 'high', 'max'] },
    'GLM-5.3': { label: 'GLM-5.3 (Flagship • 1M ctx)', isFree: false, ctx: 1000000, defaultEffort: 'max', efforts: ['low', 'high', 'max'] },
    'GLM-5.4': { label: 'GLM-5.4 (New • 1M ctx)', isFree: false, ctx: 1000000, defaultEffort: 'high', efforts: ['low', 'high', 'max'] },
    'GLM-5.2': { label: 'GLM-5.2 (Start Plan)', isFree: true, ctx: 1000000, defaultEffort: '', efforts: [] },
    'GLM-5-Turbo': { label: 'GLM-5-Turbo (Fast • 200K)', isFree: false, ctx: 200000, defaultEffort: '', efforts: [] },
  };
  const candidateIds = [...new Set([...builtinRuleIds, ...v2Models.keys(), 'GLM-5.3-Flash', 'GLM-5.3', 'GLM-5.4', 'GLM-5.2', 'GLM-5-Turbo'])];
  const models = [];
  for (const mid of candidateIds) {
    const meta = builtInSpecs[mid];
    const v2Entry = v2Models.get(mid)?.mSpec;
    if (!meta && !v2Entry) continue;
    const ctx = Number(v2Entry?.limit?.context) || meta?.ctx || 1000000;
    const rawVariants = Array.isArray(v2Entry?.reasoning?.variants) ? v2Entry.reasoning.variants.map(safeText).filter(Boolean) : [];
    const efforts = meta ? meta.efforts : (rawVariants.includes('low') ? rawVariants : defaultEfforts);
    const modelObj = {
      id: mid,
      label: meta?.label || `${safeText(v2Entry?.name) || mid} (${Math.round(ctx / 1000)}K)`,
      isFree: Boolean(meta?.isFree),
      contextWindow: ctx,
      defaultReasoningLevel: meta?.defaultEffort ?? safeText(v2Entry?.reasoning?.defaultVariant),
      supportedEfforts: efforts,
      visible: true,
    };
    if (quotaInfo) modelObj.quotaInfo = quotaInfo;
    models.push(modelObj);
  }
  const preferredOrder = new Map([['GLM-5.3-Flash', 0], ['GLM-5.3', 1], ['GLM-5.4', 2], ['GLM-5.2', 3], ['GLM-5-Turbo', 4]]);
  models.sort((a, b) => (preferredOrder.get(a.id) ?? 9) - (preferredOrder.get(b.id) ?? 9) || a.id.localeCompare(b.id));

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['IDE', 'CLI', 'API'];

  return {
    providerId: spec.id || 'zcode',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'ide',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'CLI',
    leadWriteCapable: Boolean(spec.leadWriteCapable ?? true),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 2,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'ZCode (Multi-Slot 2+)',
    vendor: spec.vendor || 'zcode',
    installed,
    liveOnline,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : '',
    source: builtinJson || v2ConfigJson || sqliteState ? 'zcode_desktop_and_cli' : 'providers_catalog',
    defaultCommand: wrapperExists ? 'node' : (spec.defaultCommand || 'zcode'),
    defaultArgs: wrapperExists
      ? [pluginWrapperJs, '-p', '--json', '--mode', 'yolo', '--no-color']
      : (Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0 ? spec.defaultArgs : ['-p', '--json']),
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--effort',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    quota,
    zcodeMeta: {
      desktopVersion,
      cliSemver,
      activePlan: planTier,
      oauthDetected,
      bundledCliPath: await fileExists(bundledCliJs) ? bundledCliJs : '',
      builtinConfigPath: await fileExists(builtinConfigPath) ? builtinConfigPath : '',
      wrapperPath: wrapperExists ? pluginWrapperJs : '',
      rateLimited,
      resetTime,
    },
    models,
  };
}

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

function sanitizeCursorModelLabel(m, fallbackSpec) {
  if (m?.clientDisplayName && m.name === 'default') return 'Auto (Smart Router • Free)';
  const ctx = Number(m?.contextTokenLimit || fallbackSpec?.contextWindow || 0);
  const maxCtx = Number(m?.contextTokenLimitForMaxMode || fallbackSpec?.maxContextWindow || 0);
  if (m?.clientDisplayName) {
    if (ctx >= 1000000) return `${m.clientDisplayName} [1M]`;
    if (maxCtx > ctx && maxCtx >= 500000) return `${m.clientDisplayName} (${Math.round(ctx / 1000)}K–${maxCtx >= 1000000 ? '1M' : `${Math.round(maxCtx / 1000)}K`} Max)`;
    if (ctx > 0) return `${m.clientDisplayName} (${Math.round(ctx / 1000)}K)`;
    return m.clientDisplayName;
  }
  return fallbackSpec?.label || m?.name || '';
}

/**
 * Discovers Cursor IDE + Cursor Agent CLI (`agent`), live state.vscdb auth/models, and local MCP/CLI config.
 * @param {object} spec Provider specification entry from providers-catalog.json.
 * @param {object} options Optional sandbox overrides for isolated testing.
 * @returns {Promise<object>} Normalized Cursor adapter status and live model catalog.
 */
export async function discoverCursorCatalog(spec = {}, options = {}) {
  const {
    cursorHomeOverride = '',
    cursorAppDataOverride = '',
    cursorProgramsOverride = '',
    cursorAgentDirOverride = '',
    cursorBinOverride = '',
    cursorEnvOverride = null,
    cursorAuthOverride = null,
  } = options;

  const isolatedSandbox = Boolean(
    cursorHomeOverride
    || cursorAppDataOverride
    || cursorProgramsOverride
    || cursorAgentDirOverride
    || cursorBinOverride
    || cursorEnvOverride
    || cursorAuthOverride !== null
    || options.dshHomeOverride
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
  const envSource = cursorEnvOverride || (isolatedSandbox ? {} : process.env);
  const localAppData = envSource.LOCALAPPDATA || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appData = envSource.APPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

  const agentDir = cursorAgentDirOverride || (isolatedSandbox ? '' : path.join(localAppData, 'cursor-agent'));
  let agentCliInstalled = false;
  let agentCliPath = '';
  let agentCliVersion = '';
  if (cursorBinOverride) {
    agentCliInstalled = await fileExists(cursorBinOverride);
    if (agentCliInstalled) agentCliPath = cursorBinOverride;
  } else if (agentDir) {
    const candidate = path.join(agentDir, 'agent.cmd');
    if (await fileExists(candidate)) {
      agentCliInstalled = true;
      agentCliPath = candidate;
    }
  }
  if (!agentCliInstalled && !isolatedSandbox) {
    for (const cmd of ['agent', 'cursor-agent']) {
      const probed = await probeCommandOnPath(cmd);
      if (probed.found) {
        agentCliInstalled = true;
        agentCliPath = probed.resolved;
        break;
      }
    }
  }
  const versionsDir = agentDir
    ? path.join(agentDir, 'versions')
    : (agentCliPath ? path.join(path.dirname(agentCliPath), 'versions') : '');
  if (versionsDir) {
    try {
      const ents = await fs.readdir(versionsDir, { withFileTypes: true });
      const verDirs = ents
        .filter((e) => e.isDirectory() && e.name !== '.running')
        .map((e) => e.name)
        .sort()
        .reverse();
      if (verDirs.length > 0) agentCliVersion = verDirs[0];
    } catch {
      // Optional versions folder
    }
  }

  const programsDir = cursorProgramsOverride || (isolatedSandbox ? '' : path.join(localAppData, 'Programs', 'cursor'));
  const ideExe = programsDir ? path.join(programsDir, 'Cursor.exe') : '';
  const ideInstalled = ideExe ? await fileExists(ideExe) : false;
  let ideVersion = '';
  if (programsDir) {
    for (const rel of [path.join('resources', 'app', 'product.json'), path.join('resources', 'app', 'package.json')]) {
      try {
        const meta = JSON.parse(await fs.readFile(path.join(programsDir, rel), 'utf8'));
        if (meta?.version) {
          ideVersion = String(meta.version).trim();
          break;
        }
      } catch {
        // Optional IDE manifest
      }
    }
  }

  const cursorAppData = cursorAppDataOverride || (isolatedSandbox ? '' : path.join(appData, 'Cursor'));
  const cursorHome = cursorHomeOverride || (isolatedSandbox ? '' : path.join(os.homedir(), '.cursor'));

  let email = '';
  let membershipType = '';
  let hasIdeToken = false;
  let totalCatalogModels = 0;
  let liveDefaultModels = [];
  if (cursorAppData) {
    const stateDbPath = path.join(cursorAppData, 'User', 'globalStorage', 'state.vscdb');
    if (await fileExists(stateDbPath)) {
      let db;
      try {
        const sqliteMod = await import('node:sqlite');
        if (typeof sqliteMod?.DatabaseSync === 'function') {
          db = new sqliteMod.DatabaseSync(stateDbPath, { open: true, readOnly: true });
          const rows = db.prepare(`
          SELECT key, value FROM ItemTable
          WHERE key IN (
            'cursorAuth/cachedEmail',
            'cursorAuth/stripeMembershipType',
            'cursorAuth/accessToken',
            'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser'
          )
        `).all();
        for (const r of rows) {
          if (r.key === 'cursorAuth/cachedEmail') email = String(r.value || '').trim();
          else if (r.key === 'cursorAuth/stripeMembershipType') membershipType = String(r.value || '').trim();
          else if (r.key === 'cursorAuth/accessToken') hasIdeToken = hasNonEmptyCredentialValue(String(r.value || ''));
          else if (r.key.endsWith('applicationUser') && r.value) {
            try {
              const appObj = JSON.parse(String(r.value));
              const rawList = Array.isArray(appObj?.availableDefaultModels2) ? appObj.availableDefaultModels2 : [];
              totalCatalogModels = rawList.length;
              liveDefaultModels = rawList.filter((m) => m?.name && m.defaultOn);
            } catch {
              // Ignore malformed applicationUser blob
            }
          }
        }
        }
      } catch {
        // Ignore sqlite read/lock error gracefully
      } finally {
        try { db?.close(); } catch {}
      }
    }
  }

  let approvalMode = '';
  let mcpServerCount = 0;
  let cliAuthFilePresent = false;
  if (cursorHome) {
    try {
      const cliCfg = JSON.parse(await fs.readFile(path.join(cursorHome, 'cli-config.json'), 'utf8'));
      if (cliCfg?.approvalMode) approvalMode = String(cliCfg.approvalMode).trim();
    } catch {}
    try {
      const mcpCfg = JSON.parse(await fs.readFile(path.join(cursorHome, 'mcp.json'), 'utf8'));
      if (mcpCfg?.mcpServers && typeof mcpCfg.mcpServers === 'object') {
        mcpServerCount = Object.keys(mcpCfg.mcpServers).length;
      }
    } catch {}
    for (const authFile of [path.join(cursorHome, 'auth.json'), !isolatedSandbox ? path.join(os.homedir(), '.config', 'cursor', 'auth.json') : '']) {
      if (!authFile) continue;
      try {
        const authJson = JSON.parse(await fs.readFile(authFile, 'utf8'));
        if (hasNonEmptyCredentialValue(authJson?.accessToken || authJson?.token || authJson?.apiKey)) {
          cliAuthFilePresent = true;
          break;
        }
      } catch {}
    }
  }

  const rawApiKey = String(envSource.CURSOR_API_KEY || envSource.CURSOR_AUTH_TOKEN || '').trim();
  const hasApiKeyEnv = hasNonEmptyCredentialValue(rawApiKey);
  let cliLoggedIn = Boolean(cliAuthFilePresent || hasApiKeyEnv);
  if (cursorAuthOverride && typeof cursorAuthOverride === 'object') {
    if (cursorAuthOverride.cliLoggedIn !== undefined) cliLoggedIn = Boolean(cursorAuthOverride.cliLoggedIn);
    if (cursorAuthOverride.hasIdeToken !== undefined) hasIdeToken = Boolean(cursorAuthOverride.hasIdeToken);
    if (cursorAuthOverride.email !== undefined) email = String(cursorAuthOverride.email || '');
    if (cursorAuthOverride.membershipType !== undefined) membershipType = String(cursorAuthOverride.membershipType || '');
  }

  const installed = Boolean(agentCliInstalled || ideInstalled);
  let authStatus = 'NOT_INSTALLED';
  let authReady = false;
  if (agentCliInstalled && cliLoggedIn) {
    authStatus = 'READY_CLI';
    authReady = true;
  } else if (hasApiKeyEnv) {
    authStatus = 'READY_API';
    authReady = true;
  } else if (ideInstalled && hasIdeToken) {
    authStatus = 'READY_IDE_DESKTOP';
    authReady = true;
  } else if (installed) {
    authStatus = 'NEEDS_LOGIN';
    authReady = false;
  }

  let cliVersion = 'not_on_path';
  if (ideInstalled && agentCliInstalled) {
    cliVersion = `Cursor ${ideVersion || 'IDE'} + agent ${agentCliVersion || 'CLI'}`.trim();
  } else if (ideInstalled) {
    cliVersion = `Cursor ${ideVersion || 'IDE'}`.trim();
  } else if (agentCliInstalled) {
    cliVersion = `agent ${agentCliVersion || 'CLI'}`.trim();
  }

  const specModels = Array.isArray(spec.models) ? spec.models : [];
  const specById = new Map(specModels.map((m) => [m.id, m]));
  let models;
  if (liveDefaultModels.length > 0) {
    models = liveDefaultModels.map((m) => {
      const fb = specById.get(m.name);
      return {
        id: m.name,
        label: sanitizeCursorModelLabel(m, fb),
        isFree: m.name === 'default' || Boolean(fb?.isFree),
        contextWindow: Number(m.contextTokenLimit || fb?.contextWindow || 200000),
        maxContextWindow: Number(m.contextTokenLimitForMaxMode || fb?.maxContextWindow || m.contextTokenLimit || 200000),
        supportsImages: m.supportsImages !== undefined ? Boolean(m.supportsImages) : Boolean(fb?.supportsImages),
        visible: true,
        isDefault: m.name === 'default',
      };
    });
  } else {
    models = specModels.length > 0
      ? specModels
      : [
        { id: 'default', label: 'Auto (Smart Router • Free)', isFree: true, contextWindow: 200000, supportsImages: true, visible: true },
        { id: 'composer-2.5', label: 'Composer 2.5 (Agent • 200K)', contextWindow: 200000, visible: true },
      ];
  }

  const freeTierLabel = membershipType && membershipType !== 'free'
    ? `Cursor ${membershipType.charAt(0).toUpperCase() + membershipType.slice(1)}`
    : (spec?.freeOffer?.tierLabel || 'Cursor Hobby (Free • Auto)');

  return {
    providerId: spec.id || 'cursor',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels: Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
      ? spec.supportedChannels
      : ['CLI', 'IDE', 'API'],
    defaultChannel: spec.defaultChannel || 'IDE',
    leadWriteCapable: spec.leadWriteCapable !== undefined ? Boolean(spec.leadWriteCapable) : true,
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 2,
    apiEnvHints: Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0 ? spec.apiEnvHints : ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'],
    apiKeyDetected: hasApiKeyEnv,
    displayName: spec.displayName || 'Cursor',
    vendor: spec.vendor || 'cursor',
    installed,
    liveOnline: authReady,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: agentCliInstalled ? 'agent' : (ideInstalled ? 'Cursor.exe' : ''),
    source: liveDefaultModels.length > 0 ? 'cursor_state_vscdb_and_cli' : 'cursor_local_probe',
    defaultCommand: spec.defaultCommand || 'agent',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['-p', '--output-format', 'json', '--trust', '--yolo'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '',
    supportsEffort: Boolean(spec.supportsEffort),
    supportedEfforts: Array.isArray(spec.supportedEfforts) ? spec.supportedEfforts : [],
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer ? { ...spec.freeOffer, tierLabel: freeTierLabel } : null,
    quota: {
      planTier: freeTierLabel,
      email,
      totalCatalogModels,
    },
    cursorMeta: {
      ideVersion,
      ideInstalled,
      agentCliVersion,
      agentCliInstalled,
      agentCliPath,
      email,
      membershipType: membershipType || 'free',
      hasIdeToken,
      cliLoggedIn,
      totalCatalogModels,
      approvalMode,
      mcpServerCount,
    },
    models,
  };
}
