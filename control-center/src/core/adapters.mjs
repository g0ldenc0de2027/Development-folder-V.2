import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJsonSafe } from './config-store.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_CLAUDE_MODELS = [
  { id: '', label: 'Claude CLI Default (Account Setting)', tier: 'default', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'opus', label: 'opus (Alias — Latest Opus)', tier: 'opus', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'sonnet', label: 'sonnet (Alias — Latest Sonnet)', tier: 'sonnet', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'haiku', label: 'haiku (Alias — Fast Haiku)', tier: 'haiku', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'claude-opus-5-5', label: 'claude-opus-5-5', tier: 'opus', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5', tier: 'sonnet', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-4-6', label: 'claude-opus-4-6', tier: 'opus', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6', tier: 'sonnet', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5', tier: 'haiku', supportedEfforts: ['low', 'medium', 'high'], visible: true },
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

export async function discoverClaudeCatalog({ claudeHomeOverride = '', claudeBinOverride = '' } = {}) {
  const resolved = resolveClaudeBinaryPaths();
  const claudeHome = claudeHomeOverride || resolved.claudeHome;
  const candidateBin = claudeBinOverride || ((await fileExists(resolved.localBin)) ? resolved.localBin : 'claude');

  const probe = await runQuickVersion(candidateBin, ['--version'], 3500);
  const installed = probe.ok;
  const credsPath = path.join(claudeHome, '.credentials.json');
  const hasCredentialsFile = await fileExists(credsPath);
  let credsNonEmpty = false;
  if (hasCredentialsFile) {
    try {
      const st = await fs.stat(credsPath);
      credsNonEmpty = st.size > 20;
    } catch {}
  }

  const settings = await readJsonSafe(path.join(claudeHome, 'settings.json'), null);
  const configuredModel = typeof settings?.model === 'string' ? settings.model.trim() : '';

  const models = DEFAULT_CLAUDE_MODELS.map((m) => ({ ...m }));
  if (configuredModel && !models.some((m) => m.id === configuredModel)) {
    models.splice(1, 0, {
      id: configuredModel,
      label: `${configuredModel} (Configured in settings.json)`,
      tier: 'configured',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      visible: true,
    });
  }

  return {
    providerId: 'claude',
    group: 'primary',
    builtIn: true,
    category: 'cli',
    executionMode: 'cli_headless',
    supportedChannels: ['CLI', 'API', 'IDE'],
    defaultChannel: 'CLI',
    leadWriteCapable: true,
    defaultMaxConcurrent: 1,
    apiEnvHints: ['ANTHROPIC_API_KEY'],
    apiKeyDetected: Boolean(process.env.ANTHROPIC_API_KEY),
    displayName: 'Anthropic Claude',
    vendor: 'anthropic',
    installed,
    liveOnline: installed && credsNonEmpty,
    authReady: installed && credsNonEmpty,
    authStatus: !installed ? 'NOT_INSTALLED' : credsNonEmpty ? 'READY' : 'AUTH_REQUIRED',
    cliVersion: probe.versionText,
    source: installed ? 'claude_cli_live' : 'claude_cli_missing',
    supportsEffort: true,
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    supportsFallbackModel: true,
    supportsProfile: false,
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

export async function discoverWorkBuddyCatalog(spec = {}, { workbuddyHomeOverride = '', workbuddyProgramsOverride = '' } = {}) {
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
  const authReady = Boolean(apiKeyDetected);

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
    models,
  };
}

async function probeDeclarativeProvider(spec, options = {}) {
  if (spec?.id === 'workbuddy-ai' && spec.group !== 'custom') {
    return discoverWorkBuddyCatalog(spec, options);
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
    models: Array.isArray(spec.models) ? spec.models : [],
  };
}

export async function discoverExtendedAndCustomProviders({ store, controlConfig, workbuddyHomeOverride = '', workbuddyProgramsOverride = '' } = {}) {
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

  const probed = await Promise.all(combined.map((spec) => probeDeclarativeProvider(spec, { workbuddyHomeOverride, workbuddyProgramsOverride })));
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
