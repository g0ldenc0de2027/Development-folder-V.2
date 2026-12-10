import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readJsonSafe } from './config-store.mjs';

const execFileAsync = promisify(execFile);

const CLAUDE_AUTH_CACHE = new Map();
const CLAUDE_AUTH_CACHE_TTL_MS = 30_000;

const DEFAULT_CLAUDE_MODELS = [
  { id: '', label: 'Claude CLI Default (Account Setting)', tier: 'default', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'fable', label: 'fable (Alias — Latest Fable 5 • Flagship 1M)', tier: 'fable', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-fable-5[1m]', label: 'Claude Fable 5 (1M Context)', tier: 'fable', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'opus', label: 'opus (Alias — Latest Opus)', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-4-7', label: 'Claude Opus 4.7', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'sonnet', label: 'sonnet (Alias — Latest Sonnet)', tier: 'sonnet', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'sonnet[1m]', label: 'Sonnet 1M (Extended Context)', tier: 'sonnet', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', tier: 'sonnet', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'haiku', label: 'haiku (Alias — Fast Haiku)', tier: 'haiku', contextWindow: 200000, maxContextWindow: 200000, supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', tier: 'haiku', contextWindow: 200000, maxContextWindow: 200000, supportedEfforts: ['low', 'medium', 'high'], visible: true },
];

const ANTIGRAVITY_FALLBACK_MODELS = [
  { id: '', label: 'Active IDE Model (Inherit Session)', tier: 'inherit', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'pro', label: 'pro (High-Capability Subagent Tier)', tier: 'pro', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'flash', label: 'flash (Balanced Fast Subagent Tier)', tier: 'flash', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'flash_lite', label: 'flash_lite (Lightweight Tier)', tier: 'flash_lite', supportedEfforts: ['low', 'medium'], visible: true },
];

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function runQuickVersion(filePath, args, timeoutMs = 3500) {
  try {
    const { stdout, stderr } = await execFileAsync(filePath, args, {
      timeout: timeoutMs,
      windowsHide: true,
    });
    const line = `${stdout || ''}\n${stderr || ''}`
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0);
    return { ok: true, versionText: line || 'installed' };
  } catch (err) {
    return { ok: false, versionText: err?.code === 'ENOENT' ? 'not_found' : (err?.message || 'probe_error') };
  }
}

async function probeCommandOnPath(cmdName) {
  const clean = String(cmdName || '').trim();
  if (!clean || /[&|;><`$()\\/]/.test(clean)) return { found: false, resolved: '' };
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, [clean], { timeout: 2500, windowsHide: true });
    const first = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
    return { found: Boolean(first), resolved: first };
  } catch {
    return { found: false, resolved: '' };
  }
}

function resolveCodexBinaryPaths() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const codexJs = path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return { codexJs, codexHome };
}

function resolveClaudeBinaryPaths() {
  const claudeHome = path.join(os.homedir(), '.claude');
  const localBin = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return { claudeHome, localBin };
}

function parseEffortFromLabel(label) {
  const m = /\((Low|Medium|High|XHigh|Max)\)\s*$/i.exec(String(label || ''));
  return m ? m[1].toLowerCase() : 'high';
}

function appendCustomModels(providerModels, customSlugs = [], defaultEfforts = []) {
  const result = [...providerModels];
  const seen = new Set(result.map((m) => m.id));
  for (const slug of customSlugs) {
    const clean = String(slug || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push({
      id: clean,
      label: `${clean} (Custom)`,
      visible: true,
      custom: true,
      supportedEfforts: defaultEfforts,
    });
  }
  return result;
}

export function isLoopbackAddress(addr) {
  if (typeof addr !== 'string') return false;
  const trimmed = addr.trim();
  const match = /^(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/i.exec(trimmed);
  if (!match) return false;
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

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
          redirect: 'error',
          signal: controller.signal,
        }),
        fetch(`http://${lsAddress}/exa.language_server_pb.LanguageServerService/GetUserStatus`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': csrfToken },
          body: '{}',
          redirect: 'error',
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

function safeText(v) {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v).trim();
  return '';
}

function isSafeVersionSegment(v) {
  const clean = safeText(v);
  return Boolean(clean && clean !== '.' && clean !== '..' && !clean.includes('..') && /^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(clean));
}

function compareSemverDesc(a, b) {
  const pa = a.split(/[.-]/).map((s) => (/^\d+$/.test(s) ? Number(s) : s));
  const pb = b.split(/[.-]/).map((s) => (/^\d+$/.test(s) ? Number(s) : s));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (typeof va === 'number' && typeof vb === 'number') {
      if (va !== vb) return vb - va;
    } else {
      const sa = String(va);
      const sb = String(vb);
      if (sa !== sb) return sb.localeCompare(sa);
    }
  }
  return 0;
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

function hasNonEmptyCredentialValue(entry) {
  if (typeof entry === 'string') return entry.trim().length > 0;
  if (!entry || typeof entry !== 'object') return false;
  for (const field of ['key', 'token', 'access', 'apiKey', 'accessToken']) {
    const val = entry[field];
    if (typeof val === 'string' && val.trim().length > 0) return true;
  }
  return Object.values(entry).some((v) => typeof v === 'string' && v.trim().length > 0);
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
const GROK_CLI_CACHE_TTL_MS = 30_000;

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

  let cliSemver = '';
  if (detectedPath && !/\.(cmd|bat|ps1)$/i.test(detectedPath)) {
    const vProbe = await runQuickVersion(detectedPath, ['--version'], 2500);
    const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(vProbe.ok ? vProbe.versionText : '');
    if (m) cliSemver = m[0];
  }

  const modelsCache = await readJsonSafe(path.join(grokHome, 'models_cache.json'), null);
  if (!cliSemver && modelsCache?.grok_version) {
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

  let cliLoggedIn = false;
  if (grokAuthOverride && typeof grokAuthOverride === 'object') {
    cliLoggedIn = Boolean(grokAuthOverride.loggedIn);
  } else if (detectedPath && allowHostProbes) {
    const cacheKey = `grok:${detectedPath}`;
    const cached = GROK_CLI_CACHE.get(cacheKey);
    if (cached && (Date.now() - cached.tsMs) < GROK_CLI_CACHE_TTL_MS) {
      cliLoggedIn = cached.loggedIn;
    } else {
      let out = '';
      try {
        const res = await execFileAsync(detectedPath, ['models'], { timeout: 3500, windowsHide: true });
        out = `${res?.stdout || ''}\n${res?.stderr || ''}`;
      } catch (err) {
        out = `${err?.stdout || ''}\n${err?.stderr || ''}`;
      }
      cliLoggedIn = Boolean(out.trim() && !/not authenticated|not signed in/i.test(out));
      GROK_CLI_CACHE.set(cacheKey, { tsMs: Date.now(), loggedIn: cliLoggedIn });
    }
  } else {
    cliLoggedIn = fileTokenUnexpired;
  }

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
        const res = await fetch('https://api.deepseek.com/models', {
          headers: { Authorization: `Bearer ${rawApiKey}` },
          redirect: 'error',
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

async function probeDeclarativeProvider(spec, options = {}) {
  if (spec?.id === 'cursor' && spec.group !== 'custom') {
    return discoverCursorCatalog(spec, options);
  }
  if (spec?.id === 'deepseek-harness' && spec.group !== 'custom') {
    return discoverDeepSeekHarnessCatalog(spec, options);
  }
  if (spec?.id === 'grok-bot' && spec.group !== 'custom') {
    return discoverGrokBotCatalog(spec, options);
  }
  if (spec?.id === 'kimi' && spec.group !== 'custom') {
    return discoverKimiCatalog(spec, options);
  }
  if (spec?.id === 'minimax-code' && spec.group !== 'custom') {
    return discoverMiniMaxCodeCatalog(spec, options);
  }
  if (spec?.id === 'workbuddy-ai' && spec.group !== 'custom') {
    return discoverWorkBuddyCatalog(spec, options);
  }
  if (spec?.id === 'xiaomi-mimo' && spec.group !== 'custom') {
    return discoverXiaomiMimoCatalog(spec, options);
  }
  if (spec?.id === 'qoder' && spec.group !== 'custom') {
    return discoverQoderCatalog(spec, options);
  }
  if (spec?.id === 'github-copilot' && spec.group !== 'custom') {
    return discoverGitHubCopilotCatalog(spec, options);
  }
  if (spec?.id === 'zcode' && spec.group !== 'custom') {
    return discoverZCodeCatalog(spec, options);
  }
  if (spec?.id === 'kiro' && spec.group !== 'custom') {
    return discoverKiroCatalog(spec, options);
  }
  const hints = Array.isArray(spec.binaryHints) ? spec.binaryHints : [];
  let detectedBin = '';
  let detectedPath = '';
  for (const hint of hints) {
    const res = await probeCommandOnPath(hint);
    if (res.found) {
      detectedBin = hint;
      detectedPath = res.resolved;
      break;
    }
  }
  const installed = Boolean(detectedBin);
  const mode = spec.executionMode || 'relay_workbench';
  const supportedChannels = Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
    ? spec.supportedChannels
    : ['IDE', 'API', 'CLI'];
  const defaultChannel = spec.defaultChannel || (mode === 'cli_headless' ? 'CLI' : 'IDE');
  const apiEnvHints = Array.isArray(spec.apiEnvHints) ? spec.apiEnvHints : [];
  const apiKeyDetected = apiEnvHints.some((envName) => Boolean(process.env[envName]));
  const authStatus = installed
    ? 'READY_CLI'
    : mode === 'relay_workbench'
      ? 'RELAY_WORKBENCH'
      : 'NOT_INSTALLED';

  return {
    providerId: spec.id,
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: mode,
    supportedChannels,
    defaultChannel,
    leadWriteCapable: Boolean(spec.leadWriteCapable),
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 1,
    apiEnvHints,
    apiKeyDetected,
    displayName: spec.displayName || spec.id,
    vendor: spec.vendor || 'custom',
    installed,
    liveOnline: installed,
    authReady: installed || mode === 'relay_workbench',
    authStatus,
    cliVersion: installed ? `${detectedBin} on PATH` : (mode === 'relay_workbench' ? 'IDE Relay' : 'not_on_path'),
    detectedBinary: detectedPath ? detectedBin : '',
    source: spec.group === 'custom' ? 'user_registered' : 'providers_catalog',
    defaultCommand: spec.defaultCommand || '',
    defaultArgs: Array.isArray(spec.defaultArgs) ? spec.defaultArgs : [],
    modelFlag: spec.modelFlag || '',
    effortFlag: spec.effortFlag || '',
    supportsEffort: Boolean(spec.supportsEffort),
    supportedEfforts: Array.isArray(spec.supportedEfforts) ? spec.supportedEfforts : [],
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer || null,
    models: Array.isArray(spec.models) ? spec.models : [],
  };
}

export async function discoverExtendedAndCustomProviders({
  store,
  controlConfig,
  workbuddyHomeOverride = '',
  workbuddyProgramsOverride = '',
  workbuddyAuthDirOverride = '',
  mimoAppDataOverride = '',
  mimoDataDirOverride = '',
  mimoBinOverride = '',
  mimoEnvOverride = null,
  qoderHomeOverride = '',
  qoderProgramsOverride = '',
  qoderBinOverride = '',
  qoderEnvOverride = null,
  qoderStatusOverride = null,
  copilotHomeOverride = '',
  copilotProgramsOverride = '',
  copilotBinOverride = '',
  copilotEnvOverride = null,
  copilotRpcOverride = null,
  zcodeHomeOverride = '',
  zcodeProgramsOverride = '',
  zcodeBinOverride = '',
  zcodeEnvOverride = null,
  zcodeNowMsOverride = null,
  kiroHomeOverride = '',
  kiroAppDataOverride = '',
  kiroProgramsOverride = '',
  kiroCliBinOverride = '',
  kiroAwsCacheOverride = '',
  kiroEnvOverride = null,
  kiroWhoamiOverride = null,
  kiroModelsOverride = null,
  minimaxHomeOverride = '',
  minimaxCodeDirOverride = '',
  minimaxProgramsOverride = '',
  minimaxCliBinOverride = '',
  minimaxEnvOverride = null,
  kimiHomeOverride = '',
  kimiDesktopAppDataOverride = '',
  kimiProgramsOverride = '',
  kimiBinOverride = '',
  kimiEnvOverride = null,
  kimiNowMsOverride = null,
  grokHomeOverride = '',
  grokBotDirOverride = '',
  grokDesktopAppDataOverride = '',
  grokProgramsOverride = '',
  grokBinOverride = '',
  grokEnvOverride = null,
  grokAuthOverride = null,
  dshHomeOverride = '',
  dshProgramsOverride = '',
  dshBinOverride = '',
  dshEnvOverride = null,
  dshAuthOverride = null,
  cursorHomeOverride = '',
  cursorAppDataOverride = '',
  cursorProgramsOverride = '',
  cursorAgentDirOverride = '',
  cursorBinOverride = '',
  cursorEnvOverride = null,
  cursorAuthOverride = null,
} = {}) {
  const catalog = store ? await store.readProvidersCatalog() : { providers: [] };
  const primarySet = new Set(['antigravity', 'codex', 'claude']);
  const catalogExtended = Array.isArray(catalog?.providers)
    ? catalog.providers.filter((p) => p?.id && !primarySet.has(p.id))
    : [];
  const customList = Array.isArray(controlConfig?.customProviders) ? controlConfig.customProviders : [];

  const combined = [...catalogExtended];
  const seenIds = new Set(combined.map((p) => p.id));
  for (const custom of customList) {
    if (!custom?.id || primarySet.has(custom.id) || seenIds.has(custom.id)) continue;
    seenIds.add(custom.id);
    combined.push({ ...custom, group: 'custom' });
  }

  const probed = await Promise.all(combined.map((spec) => probeDeclarativeProvider(spec, {
    workbuddyHomeOverride,
    workbuddyProgramsOverride,
    workbuddyAuthDirOverride,
    mimoAppDataOverride,
    mimoDataDirOverride,
    mimoBinOverride,
    mimoEnvOverride,
    qoderHomeOverride,
    qoderProgramsOverride,
    qoderBinOverride,
    qoderEnvOverride,
    qoderStatusOverride,
    copilotHomeOverride,
    copilotProgramsOverride,
    copilotBinOverride,
    copilotEnvOverride,
    copilotRpcOverride,
    zcodeHomeOverride,
    zcodeProgramsOverride,
    zcodeBinOverride,
    zcodeEnvOverride,
    zcodeNowMsOverride,
    kiroHomeOverride,
    kiroAppDataOverride,
    kiroProgramsOverride,
    kiroCliBinOverride,
    kiroAwsCacheOverride,
    kiroEnvOverride,
    kiroWhoamiOverride,
    kiroModelsOverride,
    minimaxHomeOverride,
    minimaxCodeDirOverride,
    minimaxProgramsOverride,
    minimaxCliBinOverride,
    minimaxEnvOverride,
    kimiHomeOverride,
    kimiDesktopAppDataOverride,
    kimiProgramsOverride,
    kimiBinOverride,
    kimiEnvOverride,
    kimiNowMsOverride,
    grokHomeOverride,
    grokBotDirOverride,
    grokDesktopAppDataOverride,
    grokProgramsOverride,
    grokBinOverride,
    grokEnvOverride,
    grokAuthOverride,
    dshHomeOverride,
    dshProgramsOverride,
    dshBinOverride,
    dshEnvOverride,
    dshAuthOverride,
    cursorHomeOverride,
    cursorAppDataOverride,
    cursorProgramsOverride,
    cursorAgentDirOverride,
    cursorBinOverride,
    cursorEnvOverride,
    cursorAuthOverride,
  })));
  const byId = {};
  for (const item of probed) {
    byId[item.providerId] = item;
  }
  return byId;
}

/**
 * Discovers live capabilities and available models across primary, extended, and custom AI/IDE providers.
 */
export async function discoverAllAdapters(options = {}) {
  const controlConfig = options.controlConfig || (options.store ? await options.store.readControlConfig() : null);
  const customModelsMap = controlConfig?.customModels || {};

  const [antigravity, codex, claude, extended] = await Promise.all([
    discoverAntigravityCatalog(options),
    discoverCodexCatalog(options),
    discoverClaudeCatalog(options),
    discoverExtendedAndCustomProviders({ ...options, controlConfig }),
  ]);

  const primary = { antigravity, codex, claude };
  const all = { ...primary, ...extended };

  for (const [pid, adapter] of Object.entries(all)) {
    adapter.models = appendCustomModels(adapter.models || [], customModelsMap[pid] || [], adapter.supportedEfforts || []);
  }

  return {
    antigravity,
    codex,
    claude,
    primary,
    extended,
    all,
  };
}

/**
 * Hardware-style strict health evaluation: GREEN ONLY when enabled AND active channel + quota are ready.
 * Disabled or unhealthy AIs ALWAYS evaluate RED and are excluded from parallel dispatch.
 */
export function computeProviderHealth({
  adapter,
  agentConfig,
  scoreboardEntry = null,
  usageProvider = null,
  nowMs = Date.now(),
} = {}) {
  if (!agentConfig?.enabled) {
    return {
      light: 'RED',
      code: 'DISABLED_BY_USER',
      label: 'Выключен',
      reason: 'Тумблер переведён в Выкл — не участвует в запуске',
      dispatchEligible: false,
      channel: agentConfig?.channel || adapter?.defaultChannel || 'IDE',
    };
  }

  const channel = ['IDE', 'API', 'CLI'].includes(agentConfig?.channel)
    ? agentConfig.channel
    : (adapter?.defaultChannel || 'IDE');

  const cooldownIso = scoreboardEntry?.cooldownUntilUtc;
  if (cooldownIso) {
    const cdMs = Date.parse(cooldownIso);
    if (Number.isFinite(cdMs) && cdMs > nowMs) {
      return {
        light: 'RED',
        code: 'COOLDOWN_ACTIVE',
        label: 'Cooldown',
        reason: `Временная пауза (Cooldown) до ${cooldownIso}`,
        dispatchEligible: false,
        channel,
      };
    }
  }

  const agLow = usageProvider?.quota?.lowestQuotaPercent;
  const codexUsed = usageProvider?.quota?.primary?.usedPercent;
  if ((typeof agLow === 'number' && agLow <= 5) || (typeof codexUsed === 'number' && codexUsed >= 98)) {
    return {
      light: 'RED',
      code: 'QUOTA_EXHAUSTED',
      label: 'Квота исчерпана',
      reason: typeof agLow === 'number' ? `Остаток квоты ${agLow}%` : `Лимит использован на ${codexUsed}%`,
      dispatchEligible: false,
      channel,
    };
  }

  if (channel === 'CLI') {
    if (!adapter?.installed) {
      return {
        light: 'RED',
        code: 'NOT_INSTALLED',
        label: 'CLI не найден',
        reason: 'Исполняемый файл CLI не обнаружен на PATH — выберите IDE/API или установите CLI',
        dispatchEligible: false,
        channel,
      };
    }
    if (!adapter?.authReady && adapter?.authStatus === 'RPC_UNAVAILABLE') {
      return {
        light: 'RED',
        code: 'RPC_UNAVAILABLE',
        label: 'RPC недоступен',
        reason: 'Для найденной точки входа Copilot недоступна проверка CLI через RPC',
        dispatchEligible: false,
        channel,
      };
    }
    if (!adapter?.authReady) {
      return {
        light: 'RED',
        code: 'AUTH_REQUIRED',
        label: 'Нужен вход',
        reason: `Авторизация CLI не подтверждена (${adapter?.authStatus || 'AUTH_REQUIRED'})`,
        dispatchEligible: false,
        channel,
      };
    }
  } else if (channel === 'API') {
    const hasKey = Boolean(agentConfig?.apiConfigured) || Boolean(adapter?.apiKeyDetected);
    if (!hasKey) {
      const hint = Array.isArray(adapter?.apiEnvHints) && adapter.apiEnvHints.length > 0
        ? adapter.apiEnvHints.join(' / ')
        : 'API_KEY';
      return {
        light: 'RED',
        code: 'API_KEY_REQUIRED',
        label: 'Нет API-ключа',
        reason: `Задайте ${hint} или включите флаг API-ключа в карточке`,
        dispatchEligible: false,
        channel,
      };
    }
  } else if (adapter?.providerId === 'antigravity' && adapter?.liveOnline === false && adapter?.source === 'fallback_aliases_unsafe_ls_address') {
    return {
      light: 'RED',
      code: 'UNSAFE_LS_ADDRESS',
      label: 'Ошибка IDE',
      reason: 'Некорректный loopback-адрес Language Server IDE',
      dispatchEligible: false,
      channel,
    };
  }

  return {
    light: 'GREEN',
    code: 'READY',
    label: 'Готов к работе',
    reason: channel === 'CLI'
      ? `CLI активен (${adapter?.cliVersion || 'ready'})`
      : channel === 'API'
        ? 'API-канал подтверждён (ZDR / spend-cap)'
        : (adapter?.liveOnline ? 'IDE Live подключена' : 'IDE / Relay готов к работе'),
    dispatchEligible: true,
    channel,
  };
}
