import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import {
  ANTIGRAVITY_FALLBACK_MODELS,
  DEFAULT_CLAUDE_MODELS,
  compareSemverDesc,
  execFileAsync,
  fileExists,
  hasNonEmptyCredentialValue,
  isLoopbackAddress,
  isSafeVersionSegment,
  parseEffortFromLabel,
  probeCommandOnPath,
  resolveClaudeBinaryPaths,
  resolveCodexBinaryPaths,
  runQuickVersion,
  safeText,
} from './shared.mjs';

const CLAUDE_AUTH_CACHE = new Map();
const CLAUDE_AUTH_CACHE_TTL_MS = 30_000;

export async function discoverAntigravityCatalog({ store, lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS, csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN } = {}) {
  const models = [];
  const seen = new Set();
  const pushModel = (item) => {
    const key = `${item.id}::${item.label}`;
    if (seen.has(key)) return;
    seen.add(key);
    models.push(item);
  };

  let source = 'fallback_aliases';
  let liveOnline = false;
  let planStatus = null;

  if (lsAddress && !isLoopbackAddress(lsAddress)) {
    source = 'fallback_aliases_unsafe_ls_address';
  } else if (lsAddress && csrfToken) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const [mcRes, usRes] = await Promise.all([
        fetch(`http://${lsAddress}/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': csrfToken },
          body: '{}',
          signal: controller.signal,
        }),
        fetch(`http://${lsAddress}/exa.language_server_pb.LanguageServerService/GetUserStatus`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': csrfToken },
          body: '{}',
          signal: controller.signal,
        }).catch(() => null),
      ]);
      clearTimeout(timer);

      if (usRes?.ok) {
        const usData = await usRes.json().catch(() => null);
        const ps = usData?.userStatus?.planStatus;
        if (ps && typeof ps === 'object') {
          planStatus = {
            planName: String(ps.planInfo?.planName || ''),
            teamsTier: String(ps.planInfo?.teamsTier || ''),
            monthlyPromptCredits: Number(ps.planInfo?.monthlyPromptCredits || 0),
            availablePromptCredits: Number(ps.availablePromptCredits || 0),
            monthlyFlowCredits: Number(ps.planInfo?.monthlyFlowCredits || 0),
            availableFlowCredits: Number(ps.availableFlowCredits || 0),
            maxNumChatInputTokens: Number(ps.planInfo?.maxNumChatInputTokens || 0),
          };
        }
      }

      if (mcRes.ok) {
        const data = await mcRes.json();
        const configs = Array.isArray(data?.clientModelConfigs) ? data.clientModelConfigs : [];
        if (configs.length > 0) {
          source = 'antigravity_ls_live';
          liveOnline = true;
          pushModel(ANTIGRAVITY_FALLBACK_MODELS[0]);
          for (const cfg of configs) {
            const label = String(cfg?.label || '').trim();
            const modelId = String(cfg?.modelOrAlias?.alias || cfg?.modelOrAlias?.model || label).trim();
            if (!label && !modelId) continue;
            const remFrac = cfg?.quotaInfo?.remainingFraction;
            const remainingPercent = Number.isFinite(Number(remFrac))
              ? Math.round(Number(remFrac) * 1000) / 10
              : null;
            pushModel({
              id: modelId,
              label: label || modelId,
              tier: parseEffortFromLabel(label),
              supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
              supportsImages: Boolean(cfg?.supportsImages),
              quotaInfo: remainingPercent !== null
                ? {
                    remainingFraction: Number(remFrac),
                    remainingPercent,
                    resetTime: String(cfg?.quotaInfo?.resetTime || ''),
                  }
                : null,
              visible: true,
            });
          }
        }
      }
    } catch {
      // Fallback cleanly to runtime snapshot captured at install time
    }
  }

  if (models.length === 0 && store?.antigravityModelsCachePath) {
    const cached = await readJsonSafe(store.antigravityModelsCachePath, null);
    if (!planStatus && cached?.planStatus && typeof cached.planStatus === 'object') {
      planStatus = cached.planStatus;
    }
    if (Array.isArray(cached?.models) && cached.models.length > 0) {
      source = 'antigravity_cached_catalog';
      pushModel(ANTIGRAVITY_FALLBACK_MODELS[0]);
      for (const item of cached.models) {
        if (!item || typeof item !== 'object') continue;
        const id = String(item.id || item.label || '').trim();
        const label = String(item.label || item.id || '').trim();
        if (!id && !label) continue;
        const remFrac = item?.quotaInfo?.remainingFraction;
        const remainingPercent = Number.isFinite(Number(remFrac))
          ? Math.round(Number(remFrac) * 1000) / 10
          : null;
        pushModel({
          id,
          label,
          tier: parseEffortFromLabel(label),
          supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
          supportsImages: Boolean(item?.supportsImages),
          quotaInfo: remainingPercent !== null
            ? {
                remainingFraction: Number(remFrac),
                remainingPercent,
                resetTime: String(item?.quotaInfo?.resetTime || ''),
              }
            : null,
          visible: true,
        });
      }
    }
  }

  for (const fb of ANTIGRAVITY_FALLBACK_MODELS) {
    pushModel(fb);
  }

  return {
    providerId: 'antigravity',
    group: 'primary',
    builtIn: true,
    category: 'ide',
    executionMode: 'coordinator_native',
    supportedChannels: ['IDE', 'API', 'CLI'],
    defaultChannel: 'IDE',
    leadWriteCapable: true,
    defaultMaxConcurrent: 2,
    apiEnvHints: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    apiKeyDetected: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
    displayName: 'Antigravity / Gemini',
    vendor: 'google',
    installed: true,
    liveOnline,
    authReady: true,
    authStatus: liveOnline ? 'READY_LIVE_LS' : 'READY_NATIVE',
    cliVersion: liveOnline ? 'LS Live' : 'native',
    source,
    planStatus,
    supportsEffort: true,
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    supportsFallbackModel: false,
    supportsProfile: false,
    models,
  };
}

export async function discoverCodexCatalog({ codexHomeOverride = '', codexJsOverride = '' } = {}) {
  const resolved = resolveCodexBinaryPaths();
  const codexHome = codexHomeOverride || resolved.codexHome;
  const codexJs = codexJsOverride || resolved.codexJs;
  const hasJs = await fileExists(codexJs);
  const authExists = await fileExists(path.join(codexHome, 'auth.json'));
  const cachePath = path.join(codexHome, 'models_cache.json');
  const cache = await readJsonSafe(cachePath, null);

  let versionText = 'not_found';
  if (hasJs) {
    const probe = await runQuickVersion(process.execPath, [codexJs, '--version'], 3500);
    versionText = probe.ok ? probe.versionText : 'installed';
  }

  const models = [
    {
      id: '',
      label: 'Account Default Model (Codex CLI Default)',
      visibility: 'list',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      visible: true,
    },
  ];
  const seen = new Set(['']);
  let source = 'default_only';

  if (Array.isArray(cache?.models) && cache.models.length > 0) {
    source = 'codex_models_cache';
    for (const m of cache.models) {
      const slug = String(m?.slug || m?.id || '').trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const vis = String(m?.visibility || 'list');
      const efforts = Array.isArray(m?.supported_reasoning_levels)
        ? m.supported_reasoning_levels.map((r) => String(r?.effort || '').trim()).filter(Boolean)
        : ['low', 'medium', 'high', 'xhigh'];
      models.push({
        id: slug,
        label: String(m?.display_name || slug),
        description: String(m?.description || ''),
        visibility: vis,
        defaultReasoningLevel: String(m?.default_reasoning_level || ''),
        supportedEfforts: efforts.length > 0 ? efforts : ['low', 'medium', 'high', 'xhigh'],
        contextWindow: Number(m?.context_window || 0) || null,
        maxContextWindow: Number(m?.max_context_window || 0) || null,
        effectiveContextPercent: Number(m?.effective_context_window_percent || 0) || null,
        serviceTiers: Array.isArray(m?.service_tiers) ? m.service_tiers : [],
        inputModalities: Array.isArray(m?.input_modalities) ? m.input_modalities : [],
        visible: vis !== 'hide',
      });
    }
  }

  return {
    providerId: 'codex',
    group: 'primary',
    builtIn: true,
    category: 'cli',
    executionMode: 'cli_headless',
    supportedChannels: ['CLI', 'API', 'IDE'],
    defaultChannel: 'CLI',
    leadWriteCapable: true,
    defaultMaxConcurrent: 1,
    apiEnvHints: ['OPENAI_API_KEY'],
    apiKeyDetected: Boolean(process.env.OPENAI_API_KEY),
    displayName: 'ChatGPT / OpenAI Codex',
    vendor: 'openai',
    installed: hasJs,
    liveOnline: hasJs && authExists,
    authReady: hasJs && authExists,
    authStatus: !hasJs ? 'NOT_INSTALLED' : authExists ? 'READY' : 'AUTH_REQUIRED',
    cliVersion: versionText,
    source,
    supportsEffort: true,
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    supportsFallbackModel: false,
    supportsProfile: true,
    models,
  };
}

function formatClaudePlanTier(rateLimitTier = '', subscriptionType = '') {
  const tier = String(rateLimitTier || '').toLowerCase();
  const sub = String(subscriptionType || '').toLowerCase();
  if (tier.includes('max_20x')) return 'Claude Max (20x)';
  if (tier.includes('max_5x')) return 'Claude Max (5x)';
  if (tier.includes('max') || sub.includes('max')) return 'Claude Max';
  if (tier.includes('pro') || sub.includes('pro')) return 'Claude Pro';
  if (tier.includes('team') || sub.includes('team')) return 'Claude Team';
  if (tier.includes('enterprise') || sub.includes('enterprise')) return 'Claude Enterprise';
  return 'Claude CLI';
}

export async function discoverClaudeCatalog({
  claudeHomeOverride = '',
  claudeBinOverride = '',
  claudeJsonOverride = '',
  claudeAuthOverride = null,
  claudeEnvOverride = null,
} = {}) {
  const isolatedSandbox = Boolean(
    claudeHomeOverride || claudeBinOverride || claudeJsonOverride || claudeAuthOverride || claudeEnvOverride,
  );
  const resolved = resolveClaudeBinaryPaths();
  const claudeHome = claudeHomeOverride || resolved.claudeHome;
  const candidateBin = claudeBinOverride || ((await fileExists(resolved.localBin)) ? resolved.localBin : 'claude');
  const envMap = claudeEnvOverride || (isolatedSandbox ? {} : process.env);

  const probe = await runQuickVersion(candidateBin, ['--version'], 3500);
  const installed = probe.ok;

  // Safe non-secret inspection of .credentials.json (validate real tokens + expiresAt instead of size > 20)
  const credsPath = path.join(claudeHome, '.credentials.json');
  const credsJson = await readJsonSafe(credsPath, null);
  const oauth = credsJson?.claudeAiOauth || credsJson?.oauth || credsJson || null;
  const hasAccessToken = hasNonEmptyCredentialValue(oauth?.accessToken);
  const hasRefreshToken = hasNonEmptyCredentialValue(oauth?.refreshToken);
  const expiresAt = Number(oauth?.expiresAt || 0);
  const credsValid = Boolean(
    hasRefreshToken || (hasAccessToken && (expiresAt === 0 || expiresAt > Date.now())),
  );

  // Read ~/.claude.json non-secret metadata & dynamic additionalModelOptionsCache
  const claudeJsonPath = claudeJsonOverride || (
    claudeHomeOverride
      ? path.join(path.dirname(claudeHomeOverride), '.claude.json')
      : path.join(os.homedir(), '.claude.json')
  );
  const claudeJson = await readJsonSafe(claudeJsonPath, null);
  const oauthAccount = claudeJson?.oauthAccount || null;

  const subscriptionType = safeText(
    claudeAuthOverride?.subscriptionType || oauth?.subscriptionType || oauthAccount?.organizationType,
  );
  const rateLimitTier = safeText(
    claudeAuthOverride?.rateLimitTier || oauth?.rateLimitTier || oauthAccount?.organizationRateLimitTier,
  );
  const displayName = safeText(oauthAccount?.displayName);
  const installMethod = safeText(claudeJson?.installMethod);

  // Authoritative `claude auth status` probe ONLY on live host (exits 1 when logged out, still writes JSON to stdout)
  let liveAuthStatus = null;
  if (claudeAuthOverride && typeof claudeAuthOverride === 'object') {
    liveAuthStatus = claudeAuthOverride;
  } else if (installed && !isolatedSandbox) {
    const cacheKey = `auth:${candidateBin}`;
    const cached = CLAUDE_AUTH_CACHE.get(cacheKey);
    if (cached && (Date.now() - cached.tsMs) < CLAUDE_AUTH_CACHE_TTL_MS) {
      liveAuthStatus = cached.data;
    } else {
      let stdoutText = '';
      try {
        const res = await execFileAsync(candidateBin, ['auth', 'status'], { timeout: 3000, windowsHide: true });
        stdoutText = res?.stdout || '';
      } catch (err) {
        stdoutText = err?.stdout || '';
      }
      if (stdoutText.trim().startsWith('{')) {
        try {
          liveAuthStatus = JSON.parse(stdoutText);
        } catch {}
      }
      CLAUDE_AUTH_CACHE.set(cacheKey, { tsMs: Date.now(), data: liveAuthStatus });
    }
  }

  const cliLoggedIn = liveAuthStatus && typeof liveAuthStatus.loggedIn === 'boolean'
    ? liveAuthStatus.loggedIn
    : credsValid;
  const authMethod = safeText(liveAuthStatus?.authMethod) || (credsValid ? 'oauth' : 'none');
  const apiKeyDetected = Boolean(envMap?.ANTHROPIC_API_KEY);
  const authReady = Boolean(installed && (cliLoggedIn || apiKeyDetected));
  const authStatus = !installed
    ? 'NOT_INSTALLED'
    : authReady
      ? 'READY_CLI'
      : 'AUTH_REQUIRED';

  const settings = await readJsonSafe(path.join(claudeHome, 'settings.json'), null);
  const configuredModel = typeof settings?.model === 'string' ? settings.model.trim() : '';

  const models = DEFAULT_CLAUDE_MODELS.map((m) => ({ ...m }));
  const extraCacheModels = Array.isArray(claudeJson?.additionalModelOptionsCache)
    ? claudeJson.additionalModelOptionsCache
    : [];
  for (const extra of extraCacheModels) {
    const id = safeText(extra?.value);
    if (!id || models.some((m) => m.id === id)) continue;
    const is1m = /\[1m\]/i.test(id);
    const labelText = safeText(extra?.label);
    const descText = safeText(extra?.description);
    models.splice(1, 0, {
      id,
      label: labelText ? `${labelText}${is1m ? ' (1M Context)' : ''}` : id,
      description: descText,
      tier: /fable/i.test(id) ? 'fable' : /opus/i.test(id) ? 'opus' : 'custom',
      contextWindow: is1m ? 1000000 : 200000,
      maxContextWindow: 1000000,
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      visible: true,
    });
  }
  if (configuredModel && !models.some((m) => m.id === configuredModel)) {
    models.splice(1, 0, {
      id: configuredModel,
      label: `${configuredModel} (Configured in settings.json)`,
      tier: 'configured',
      contextWindow: /\[1m\]/i.test(configuredModel) ? 1000000 : 200000,
      maxContextWindow: 1000000,
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      visible: true,
    });
  }

  const planTier = formatClaudePlanTier(rateLimitTier, subscriptionType);
  const quota = (subscriptionType || rateLimitTier)
    ? {
        planTier,
        isFreePlan: false,
        lowestQuotaPercent: null,
        resetTime: null,
        source: 'claude_oauth_metadata',
      }
    : null;

  return {
    providerId: 'claude',
    group: 'primary',
    builtIn: true,
    category: 'cli',
    executionMode: 'cli_headless',
    supportedChannels: ['CLI', 'API', 'IDE'],
    defaultChannel: 'CLI',
    leadWriteCapable: true,
    defaultMaxConcurrent: 2,
    apiEnvHints: ['ANTHROPIC_API_KEY'],
    apiKeyDetected,
    displayName: 'Anthropic Claude',
    vendor: 'anthropic',
    installed,
    liveOnline: authReady,
    authReady,
    authStatus,
    cliVersion: probe.versionText,
    detectedBinary: installed ? 'claude' : '',
    defaultCommand: installed ? candidateBin : 'claude',
    defaultArgs: ['-p', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--exclude-dynamic-system-prompt-sections', '--system-prompt-snapshot', 'on'],
    modelFlag: '--model',
    effortFlag: '--effort',
    source: installed ? 'claude_cli_live' : 'claude_cli_missing',
    supportsEffort: true,
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    supportsFallbackModel: true,
    supportsProfile: false,
    quota,
    claudeMeta: {
      planTier,
      subscriptionType,
      rateLimitTier,
      organizationType: safeText(oauthAccount?.organizationType),
      displayName,
      authMethod,
      cliLoggedIn,
      credsValid,
      installMethod,
      cliPath: installed ? candidateBin : '',
    },
    models,
  };
}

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
