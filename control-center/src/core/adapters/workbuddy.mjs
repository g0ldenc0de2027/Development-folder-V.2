import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { fileExists, probeCommandOnPath } from './probes.mjs';
import { compareSemverDesc, isSafeVersionSegment, safeText } from './provider-utils.mjs';

function normalizeWorkBuddyRate(creditsRaw, isFreeNow) {
  if (isFreeNow) return '0.00x';
  const raw = safeText(creditsRaw).replace(/\s*credits$/i, '').trim();
  if (!raw) return '';
  const num = raw.replace(/^x/i, '').trim();
  return num ? `${num}x` : '';
}

export async function discoverWorkBuddyCatalog(spec = {}, { workbuddyHomeOverride = '', workbuddyProgramsOverride = '', workbuddyAuthDirOverride = '' } = {}) {
  const wbHome = workbuddyHomeOverride || path.join(os.homedir(), '.workbuddy-ai');
  const wbPrograms = workbuddyProgramsOverride || path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Programs',
    'WorkBuddyAI',
  );

  const hints = Array.isArray(spec.binaryHints) ? spec.binaryHints : ['workbuddy', 'codebuddy', 'cbc'];
  let detectedBin = '';
  let detectedPath = '';
  if (!workbuddyHomeOverride && !workbuddyProgramsOverride) {
    for (const hint of hints) {
      const res = await probeCommandOnPath(hint);
      if (res.found) {
        detectedBin = hint;
        detectedPath = res.resolved;
        break;
      }
    }
  }

  const lastLaunch = await readJsonSafe(path.join(wbHome, 'last-launch.json'), null);
  let desktopVersion = isSafeVersionSegment(lastLaunch?.version) ? safeText(lastLaunch.version) : '';

  const resolveCliInVersion = async (ver) => {
    if (!isSafeVersionSegment(ver)) return null;
    const cliRoot = path.join(wbPrograms, 'versions', ver, 'resources', 'app.asar.unpacked', 'cli');
    const liteEntry = path.join(cliRoot, 'dist', 'codebuddy-lite-wb.mjs');
    try {
      const st = await fs.stat(liteEntry);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    const pkg = await readJsonSafe(path.join(cliRoot, 'package.json'), null);
    const cliVer = safeText(pkg?.version);
    return { desktopVersion: ver, cliVer, liteEntry };
  };

  let bundledCli = await resolveCliInVersion(desktopVersion);
  if (!bundledCli) {
    try {
      const entries = await fs.readdir(path.join(wbPrograms, 'versions'), { withFileTypes: true });
      const candidates = entries
        .filter((e) => e.isDirectory() && isSafeVersionSegment(e.name))
        .map((e) => e.name)
        .sort(compareSemverDesc);
      for (const ver of candidates) {
        const hit = await resolveCliInVersion(ver);
        if (hit) {
          bundledCli = hit;
          break;
        }
      }
    } catch {}
  }
  if (bundledCli) {
    desktopVersion = bundledCli.desktopVersion;
  } else if (desktopVersion && !(await fileExists(path.join(wbPrograms, 'WorkBuddyAI.exe')))) {
    desktopVersion = '';
  }

  let cacheData = null;
  try {
    const cacheDir = path.join(wbHome, 'cache');
    const entries = await fs.readdir(cacheDir, { withFileTypes: true });
    const cfgFiles = [];
    for (const ent of entries) {
      if (!ent.isFile() || !/^acc-product-config-v3-.*\.json$/i.test(ent.name)) continue;
      const full = path.join(cacheDir, ent.name);
      const st = await fs.stat(full);
      cfgFiles.push({ full, mtimeMs: st.mtimeMs });
    }
    cfgFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const cfgFile of cfgFiles) {
      const parsed = await readJsonSafe(cfgFile.full, null);
      if (Array.isArray(parsed?.models) && parsed.models.length > 0) {
        cacheData = parsed;
        break;
      }
    }
  } catch {}

  const liveModels = [];
  if (Array.isArray(cacheData?.models) && cacheData.models.length > 0) {
    const freeNowIds = new Set();
    for (const promo of Array.isArray(cacheData.modelPromotions) ? cacheData.modelPromotions : []) {
      if (!promo?.enabled) continue;
      const badgeTxt = `${safeText(promo?.badge?.label)} ${safeText(promo?.id)}`;
      if (!/free/i.test(badgeTxt)) continue;
      for (const mid of Array.isArray(promo.modelIds) ? promo.modelIds : []) {
        const cleanMid = safeText(mid);
        if (cleanMid) freeNowIds.add(cleanMid);
      }
    }

    const proOnlyIds = new Set();
    for (const tier of Array.isArray(cacheData.modelTiers) ? cacheData.modelTiers : []) {
      if (!tier?.enabled) continue;
      const tierTxt = `${safeText(tier?.badge?.labelEn)} ${safeText(tier?.badge?.label)} ${safeText(tier?.id)}`;
      if (!/pro/i.test(tierTxt)) continue;
      for (const mid of Array.isArray(tier.modelIds) ? tier.modelIds : []) {
        const cleanMid = safeText(mid);
        if (cleanMid) proOnlyIds.add(cleanMid);
      }
    }

    const rawIds = new Set(cacheData.models.map((m) => safeText(m?.id)).filter(Boolean));
    const seen = new Set();
    for (const m of cacheData.models) {
      if (!m || typeof m !== 'object') continue;
      const id = safeText(m.id);
      if (!id || seen.has(id) || id === 'quick-answer') continue;
      if (id === 'deepseek-v4.1-flash-sg' && rawIds.has('deepseek-v4.1-flash')) continue;
      const tags = Array.isArray(m.tags) ? m.tags.map((t) => safeText(t)).filter(Boolean) : [];
      if (tags.some((t) => /^(?:text|image)-to-(?:image|video)$/.test(t))) continue;
      seen.add(id);

      const baseName = safeText(m.name) || id;
      const isFree = freeNowIds.has(id);
      const isPro = proOnlyIds.has(id);
      const rateTxt = normalizeWorkBuddyRate(m.credits, isFree);
      const metaTags = [];
      if (isFree) metaTags.push('Free now');
      if (isPro) metaTags.push('Pro Only');
      if (rateTxt) metaTags.push(rateTxt);

      const efforts = Array.isArray(m?.reasoning?.supportedEfforts)
        ? m.reasoning.supportedEfforts.map((e) => safeText(e)).filter(Boolean)
        : (safeText(m?.reasoning?.effort) ? [safeText(m.reasoning.effort)] : []);
      const defaultEffort = safeText(m?.reasoning?.defaultEffort) || safeText(m?.reasoning?.effort);
      const defaultCtx = Number(m?.contextWindow?.defaultLength || m?.maxInputTokens || 0) || null;
      const maxCtx = Array.isArray(m?.contextWindow?.supportedLengths) && m.contextWindow.supportedLengths.length > 0
        ? Math.max(...m.contextWindow.supportedLengths.map(Number).filter(Number.isFinite))
        : (Number(m?.maxInputTokens || 0) || defaultCtx);

      liveModels.push({
        id,
        label: metaTags.length > 0 ? `${baseName} (${metaTags.join(' • ')})` : baseName,
        isFree,
        defaultReasoningLevel: defaultEffort,
        supportedEfforts: efforts,
        contextWindow: defaultCtx,
        maxContextWindow: maxCtx,
        visible: true,
      });
    }
  }

  const models = liveModels.length > 0 ? liveModels : (Array.isArray(spec.models) ? spec.models : []);
  const bundledCliExists = Boolean(bundledCli);
  const installed = Boolean(bundledCliExists || detectedBin);
  const apiEnvHints = Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0
    ? spec.apiEnvHints
    : ['WORKBUDDY_API_KEY', 'CODEBUDDY_API_KEY'];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(process.env[envName]));
  const checkCliAuthDir = Boolean(workbuddyAuthDirOverride) || (!workbuddyHomeOverride && !workbuddyProgramsOverride);
  let cliAuthReady = false;
  if (checkCliAuthDir) {
    const authDir = workbuddyAuthDirOverride || path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'CodeBuddyExtension',
      'Data',
      'Public',
      'auth',
    );
    const cliAuthFile = path.join(authDir, 'Tencent-Cloud.coding-copilot.info');
    try {
      const [authStat, hasLogout] = await Promise.all([fs.stat(cliAuthFile), fileExists(`${cliAuthFile}.logout`)]);
      cliAuthReady = authStat.isFile() && authStat.size > 0 && !hasLogout;
    } catch {
      cliAuthReady = false;
    }
  }
  const cliOAuthDetected = Boolean(detectedBin && cliAuthReady);
  const authReady = Boolean(apiKeyDetected || cliOAuthDetected);

  let cliVersion = 'IDE Relay';
  if (desktopVersion && bundledCli?.cliVer) {
    cliVersion = `WorkBuddy ${desktopVersion} (CLI ${bundledCli.cliVer})`;
  } else if (desktopVersion) {
    cliVersion = `WorkBuddy ${desktopVersion}`;
  } else if (detectedBin) {
    cliVersion = `${detectedBin} on PATH`;
  }

  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['IDE', 'CLI', 'API'];
  const defaultEfforts = Array.isArray(spec.supportedEfforts) && spec.supportedEfforts.length > 0
    ? spec.supportedEfforts
    : ['low', 'medium', 'high', 'xhigh', 'max'];
  const effectiveDefaultCommand = detectedBin || (bundledCli?.liteEntry ? process.execPath : (spec.defaultCommand || 'codebuddy'));
  const baseCliArgs = Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
    ? spec.defaultArgs
    : ['-p', '--output-format', 'json'];
  const effectiveDefaultArgs = !detectedBin && bundledCli?.liteEntry
    ? [bundledCli.liteEntry, ...baseCliArgs]
    : baseCliArgs;

  return {
    providerId: spec.id || 'workbuddy-ai',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'ide',
    executionMode: spec.executionMode || 'relay_workbench',
    supportedChannels,
    defaultChannel: spec.defaultChannel || 'IDE',
    leadWriteCapable: Boolean(spec.leadWriteCapable),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || 'WorkBuddy AI',
    vendor: spec.vendor || 'workbuddy',
    installed,
    liveOnline: Boolean(desktopVersion || bundledCliExists || detectedBin),
    authReady,
    authStatus: authReady ? 'READY_CLI' : (desktopVersion ? 'READY_IDE_DESKTOP' : 'RELAY_WORKBENCH'),
    cliVersion,
    detectedBinary: detectedPath ? detectedBin : (bundledCli?.liteEntry ? 'codebuddy-lite-wb' : ''),
    source: liveModels.length > 0 ? 'workbuddy_product_cache' : 'providers_catalog',
    defaultCommand: effectiveDefaultCommand,
    defaultArgs: effectiveDefaultArgs,
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '--effort',
    supportsEffort: true,
    supportedEfforts: defaultEfforts,
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    models,
  };
}
