import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafe } from '../config-store.mjs';
import { fileExists, probeCommandOnPath, runQuickVersion } from './probes.mjs';
import { compareSemverDesc, isSafeVersionSegment, safeText } from './provider-utils.mjs';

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
  const pluginWrapperJs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'zcode-cli.mjs');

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
