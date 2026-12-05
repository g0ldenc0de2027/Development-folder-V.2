import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeRepoPath } from './redaction.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(THIS_DIR, '..', '..');

export const DEFAULT_CTRL03_PATHS = Object.freeze([
  'rules/',
  'scripts/quality-gate.ps1',
  '.githooks/',
  '.github/workflows/',
  'specification-system/tz_state.md',
  'tasks/INDEX.md',
  'docs/handoff.md',
  'CHANGELOG.md',
  'spec/СОСТОЯНИЕ.md',
]);

export const PRIMARY_PROVIDER_IDS = Object.freeze(['antigravity', 'codex', 'claude']);

export function clampInt(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeAgentEntry(src = {}, fallback = {}) {
  return {
    enabled: src.enabled === undefined ? Boolean(fallback.enabled) : Boolean(src.enabled),
    role: typeof src.role === 'string' && src.role ? src.role : (fallback.role || 'worker_and_reviewer'),
    executionMode: typeof src.executionMode === 'string' && src.executionMode
      ? src.executionMode
      : (fallback.executionMode || 'relay_workbench'),
    command: typeof src.command === 'string' ? src.command.trim() : (fallback.command || ''),
    argsTemplate: Array.isArray(src.argsTemplate)
      ? src.argsTemplate.filter((a) => typeof a === 'string')
      : (Array.isArray(fallback.argsTemplate) ? [...fallback.argsTemplate] : []),
    modelFlag: typeof src.modelFlag === 'string' ? src.modelFlag.trim() : (fallback.modelFlag || ''),
    effortFlag: typeof src.effortFlag === 'string' ? src.effortFlag.trim() : (fallback.effortFlag || ''),
    model: typeof src.model === 'string' ? src.model.trim() : (fallback.model || ''),
    reasoningEffort: typeof src.reasoningEffort === 'string' ? src.reasoningEffort.trim() : (fallback.reasoningEffort || ''),
    fallbackModel: typeof src.fallbackModel === 'string' ? src.fallbackModel.trim() : (fallback.fallbackModel || ''),
    profile: typeof src.profile === 'string' ? src.profile.trim() : (fallback.profile || ''),
    maxConcurrent: clampInt(src.maxConcurrent, 1, 8, fallback.maxConcurrent || 1),
    timeoutMinutes: clampInt(src.timeoutMinutes, 5, 120, fallback.timeoutMinutes || 25),
    maxAttempts: clampInt(src.maxAttempts, 1, 5, fallback.maxAttempts || 2),
  };
}

export function normalizeCustomProvider(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!id) return null;
  const displayName = String(raw.displayName || id).trim();
  const vendor = String(raw.vendor || 'custom').trim().toLowerCase();
  const category = ['cli', 'ide', 'hybrid'].includes(raw.category) ? raw.category : 'hybrid';
  const executionMode = ['cli_headless', 'relay_workbench'].includes(raw.executionMode)
    ? raw.executionMode
    : 'relay_workbench';
  const models = Array.isArray(raw.models)
    ? raw.models
        .map((m) => (typeof m === 'string' ? m.trim() : String(m?.id || m?.label || '').trim()))
        .filter(Boolean)
        .map((slug) => ({ id: slug, label: slug, visible: true }))
    : [];
  const supportedEfforts = Array.isArray(raw.supportedEfforts)
    ? raw.supportedEfforts.map((e) => String(e).trim()).filter(Boolean)
    : [];

  return {
    id,
    group: 'custom',
    displayName,
    vendor,
    category,
    executionMode,
    binaryHints: Array.isArray(raw.binaryHints)
      ? raw.binaryHints.map((b) => String(b).trim()).filter(Boolean)
      : (raw.command ? [String(raw.command).trim()] : [id]),
    defaultCommand: typeof raw.command === 'string' ? raw.command.trim() : id,
    defaultArgs: Array.isArray(raw.argsTemplate) ? raw.argsTemplate.map((a) => String(a)) : [],
    modelFlag: typeof raw.modelFlag === 'string' ? raw.modelFlag.trim() : '--model',
    effortFlag: typeof raw.effortFlag === 'string' ? raw.effortFlag.trim() : '',
    supportsEffort: supportedEfforts.length > 0,
    supportedEfforts,
    models: models.length > 0 ? models : [{ id: 'default', label: `${displayName} Default`, visible: true }],
  };
}

export function normalizeCustomExtension(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!id) return null;
  const title = String(raw.title || id).trim();
  const category = String(raw.category || 'Custom').trim();
  const description = String(raw.description || '').trim();
  const subcommand = Array.isArray(raw.subcommand)
    ? raw.subcommand.map((s) => String(s).trim()).filter((s) => s && !/[&|;><`$()]/.test(s))
    : [];
  if (subcommand.length === 0) return null;
  const parameters = Array.isArray(raw.parameters)
    ? raw.parameters
        .filter((p) => p && typeof p === 'object' && p.name && p.flag)
        .map((p) => ({
          name: String(p.name).trim(),
          flag: String(p.flag).trim(),
          label: String(p.label || p.name).trim(),
          type: ['string', 'number', 'boolean'].includes(p.type) ? p.type : 'string',
          default: p.default ?? '',
        }))
    : [];
  return {
    id,
    title,
    category,
    description,
    runner: 'df_cli',
    subcommand,
    acceptsTargetProject: Boolean(raw.acceptsTargetProject),
    parameters,
    ctrl03Safe: true,
    custom: true,
  };
}

export function createDefaultControlConfig() {
  return {
    schemaVersion: 3,
    updatedAtUtc: new Date().toISOString(),
    queuePaused: false,
    crossVendorRequired: true,
    enableFailover: true,
    failoverOrder: ['codex', 'claude'],
    maxParallelWave: 3,
    defaultTimeoutMinutes: 25,
    defaultMaxAttempts: 2,
    ctrl03ProtectedPaths: [...DEFAULT_CTRL03_PATHS],
    customProviders: [],
    customModels: {},
    customPricing: {},
    customExtensions: [],
    agents: {
      antigravity: normalizeAgentEntry({}, {
        enabled: true,
        role: 'coordinator_and_reviewer',
        executionMode: 'coordinator_native',
        reasoningEffort: 'high',
        maxConcurrent: 3,
      }),
      codex: normalizeAgentEntry({}, {
        enabled: true,
        role: 'worker_and_reviewer',
        executionMode: 'cli_headless',
        reasoningEffort: 'high',
        maxConcurrent: 2,
      }),
      claude: normalizeAgentEntry({}, {
        enabled: false,
        role: 'worker_and_reviewer',
        executionMode: 'cli_headless',
        model: 'sonnet',
        reasoningEffort: 'high',
        fallbackModel: 'haiku',
        maxConcurrent: 2,
      }),
    },
  };
}

export function normalizeControlConfig(raw) {
  const base = createDefaultControlConfig();
  if (!raw || typeof raw !== 'object') return base;
  const customModels = {};
  if (raw.customModels && typeof raw.customModels === 'object') {
    for (const [pid, arr] of Object.entries(raw.customModels)) {
      if (!Array.isArray(arr)) continue;
      const clean = [...new Set(arr.map((x) => String(x || '').trim()).filter(Boolean))];
      if (clean.length > 0) customModels[pid] = clean;
    }
  }
  const customProviders = [];
  const seenCustom = new Set();
  if (Array.isArray(raw.customProviders)) {
    for (const cp of raw.customProviders) {
      const norm = normalizeCustomProvider(cp);
      if (norm && !seenCustom.has(norm.id)) {
        seenCustom.add(norm.id);
        customProviders.push(norm);
      }
    }
  }

  const customPricing = {};
  if (raw.customPricing && typeof raw.customPricing === 'object') {
    for (const [mKey, val] of Object.entries(raw.customPricing)) {
      if (!mKey || !val || typeof val !== 'object') continue;
      const inp = Number(val.inputPer1M);
      const cached = Number(val.cachedInputPer1M);
      const out = Number(val.outputPer1M);
      customPricing[String(mKey).trim()] = {
        inputPer1M: Number.isFinite(inp) && inp >= 0 ? inp : 0,
        cachedInputPer1M: Number.isFinite(cached) && cached >= 0 ? cached : 0,
        outputPer1M: Number.isFinite(out) && out >= 0 ? out : 0,
        billingMode: val.billingMode === 'api_payg' ? 'api_payg' : 'subscription_included',
      };
    }
  }

  const customExtensions = [];
  const seenExt = new Set();
  if (Array.isArray(raw.customExtensions)) {
    for (const ce of raw.customExtensions) {
      const norm = normalizeCustomExtension(ce);
      if (norm && !seenExt.has(norm.id)) {
        seenExt.add(norm.id);
        customExtensions.push(norm);
      }
    }
  }

  const merged = {
    ...base,
    schemaVersion: Math.max(3, Number(raw.schemaVersion) || 3),
    updatedAtUtc: typeof raw.updatedAtUtc === 'string' ? raw.updatedAtUtc : base.updatedAtUtc,
    queuePaused: Boolean(raw.queuePaused),
    crossVendorRequired: raw.crossVendorRequired === undefined ? base.crossVendorRequired : Boolean(raw.crossVendorRequired),
    enableFailover: raw.enableFailover === undefined ? base.enableFailover : Boolean(raw.enableFailover),
    failoverOrder: Array.isArray(raw.failoverOrder) && raw.failoverOrder.length > 0
      ? raw.failoverOrder.filter((id) => typeof id === 'string' && id.length > 0)
      : [...base.failoverOrder],
    maxParallelWave: clampInt(raw.maxParallelWave, 1, 8, base.maxParallelWave),
    defaultTimeoutMinutes: clampInt(raw.defaultTimeoutMinutes, 5, 120, base.defaultTimeoutMinutes),
    defaultMaxAttempts: clampInt(raw.defaultMaxAttempts, 1, 5, base.defaultMaxAttempts),
    ctrl03ProtectedPaths: [...DEFAULT_CTRL03_PATHS],
    customProviders,
    customModels,
    customPricing,
    customExtensions,
    agents: { ...base.agents },
  };
  if (raw.agents && typeof raw.agents === 'object') {
    for (const [id, src] of Object.entries(raw.agents)) {
      if (!src || typeof src !== 'object') continue;
      merged.agents[id] = normalizeAgentEntry(src, merged.agents[id] || {});
    }
  }
  return merged;
}

export function isCtrl03ProtectedPath(repoPath, protectedList = DEFAULT_CTRL03_PATHS) {
  const norm = normalizeRepoPath(repoPath).toLowerCase();
  if (!norm) return false;
  for (const rawProt of protectedList) {
    const prot = normalizeRepoPath(rawProt).toLowerCase();
    if (!prot) continue;
    if (prot.endsWith('/')) {
      if (norm.startsWith(prot)) return true;
    } else if (norm === prot) {
      return true;
    }
  }
  return false;
}

export async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export async function writeJsonAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${crypto.randomBytes(6).toString('hex')}`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  try {
    await fs.writeFile(tmpPath, serialized, 'utf8');
    await fs.rename(tmpPath, filePath);
  } finally {
    if (fsSync.existsSync(tmpPath)) {
      try {
        await fs.unlink(tmpPath);
      } catch {}
    }
  }
}

export async function readJsonLinesTail(filePath, limit = 150) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const lines = raw.replace(/\r\n/g, '\n').split('\n').filter((line) => line.trim().length > 0);
    const slice = lines.slice(Math.max(0, lines.length - limit));
    const parsed = [];
    for (const line of slice) {
      try {
        parsed.push(JSON.parse(line));
      } catch {}
    }
    return parsed;
  } catch {
    return [];
  }
}

export async function appendJsonLine(filePath, entry) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export async function resolveWorkspaceRoots({ pluginRoot = PLUGIN_ROOT, dataDir = '' } = {}) {
  const candidates = [];
  if (dataDir) {
    candidates.push(path.join(dataDir, 'workspace-roots.json'));
  }
  candidates.push(path.join(pluginRoot, 'runtime-roots.json'));

  let fileRoots = {};
  for (const candidate of candidates) {
    const parsed = await readJsonSafe(candidate, null);
    if (parsed && typeof parsed === 'object') {
      fileRoots = parsed;
      break;
    }
  }

  const hubRoot = process.env.DF_CONTROL_HUB_ROOT || fileRoots.hubRoot || '';
  const v2Root = process.env.DF_CONTROL_V2_ROOT || fileRoots.v2Root || '';
  let kbRoot = process.env.DF_CONTROL_KB_ROOT || fileRoots.kbRoot || '';
  const devFolderRoot = process.env.DF_CONTROL_DEV_ROOT || fileRoots.devFolderRoot || '';

  // Auto-discover sibling Knowledge_Base repository if configured path is absent
  if (kbRoot && !fsSync.existsSync(kbRoot)) {
    kbRoot = '';
  }
  if (!kbRoot && devFolderRoot) {
    const workspaceTop = path.dirname(path.resolve(devFolderRoot));
    try {
      for (const dirEntry of fsSync.readdirSync(workspaceTop, { withFileTypes: true })) {
        if (!dirEntry.isDirectory()) continue;
        const candKb = path.join(workspaceTop, dirEntry.name, 'KB');
        if (fsSync.existsSync(path.join(candKb, '.git')) && fsSync.existsSync(path.join(candKb, 'knowledge'))) {
          kbRoot = candKb;
          break;
        }
      }
    } catch {}
  }

  return {
    pluginRoot,
    dataDir: dataDir || pluginRoot,
    hubRoot: hubRoot ? path.resolve(hubRoot) : '',
    v2Root: v2Root ? path.resolve(v2Root) : '',
    kbRoot: kbRoot ? path.resolve(kbRoot) : '',
    devFolderRoot: devFolderRoot ? path.resolve(devFolderRoot) : '',
    configured: Boolean(hubRoot && v2Root),
  };
}

export class ControlConfigStore {
  constructor({ roots }) {
    this.roots = roots;
  }

  get hubRoot() {
    return this.roots.hubRoot;
  }

  get controlConfigPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'control-plane-config.json')
      : path.join(this.roots.dataDir, 'control-plane-config.json');
  }

  get scoreboardPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'agent-scoreboard.json')
      : path.join(this.roots.dataDir, 'agent-scoreboard.json');
  }

  get telemetryPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'agent-telemetry.jsonl')
      : path.join(this.roots.dataDir, 'agent-telemetry.jsonl');
  }

  get operatorAuditPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'logs', 'operator-audit.jsonl')
      : path.join(this.roots.dataDir, 'operator-audit.jsonl');
  }

  get antigravityModelsCachePath() {
    return path.join(this.roots.pluginRoot, 'runtime-antigravity-models.json');
  }

  async readCapabilities() {
    const capPath = path.join(this.roots.pluginRoot, 'capabilities.json');
    return (await readJsonSafe(capPath, { schemaVersion: 1, modules: [] }));
  }

  async readProvidersCatalog() {
    const catalogPath = path.join(this.roots.pluginRoot, 'providers-catalog.json');
    return (await readJsonSafe(catalogPath, { schemaVersion: 1, providers: [] }));
  }

  async readPricingCatalog() {
    const pricingPath = path.join(this.roots.pluginRoot, 'pricing-catalog.json');
    return (await readJsonSafe(pricingPath, { schemaVersion: 1, currency: 'USD', rates: {} }));
  }

  async readRepoExtensions() {
    const candidates = [];
    if (this.roots.v2Root) {
      candidates.push(path.join(this.roots.v2Root, 'config', 'control-center', 'extensions.json'));
    }
    candidates.push(path.join(this.roots.pluginRoot, 'default-extensions.json'));
    for (const c of candidates) {
      const parsed = await readJsonSafe(c, null);
      if (parsed && Array.isArray(parsed.extensions)) {
        return parsed;
      }
    }
    return { schemaVersion: 1, extensions: [] };
  }

  async readControlConfig() {
    const raw = await readJsonSafe(this.controlConfigPath, null);
    return normalizeControlConfig(raw);
  }

  async writeControlConfig(nextConfig) {
    const normalized = normalizeControlConfig({
      ...nextConfig,
      updatedAtUtc: new Date().toISOString(),
    });
    await writeJsonAtomic(this.controlConfigPath, normalized);
    return normalized;
  }

  async readScoreboard() {
    const fallback = {
      schemaVersion: 1,
      updatedAtUtc: new Date().toISOString(),
      calibrationMinRuns: 3,
      agents: [],
    };
    const sb = await readJsonSafe(this.scoreboardPath, fallback);
    if (!Array.isArray(sb.agents)) sb.agents = [];
    return sb;
  }

  async writeScoreboard(scoreboard) {
    scoreboard.updatedAtUtc = new Date().toISOString();
    await writeJsonAtomic(this.scoreboardPath, scoreboard);
    return scoreboard;
  }

  async readTelemetry(limit = 150) {
    return await readJsonLinesTail(this.telemetryPath, limit);
  }

  async readOperatorAudit(limit = 100) {
    return await readJsonLinesTail(this.operatorAuditPath, limit);
  }

  async appendOperatorAudit(action, target, summary) {
    const entry = {
      timestampUtc: new Date().toISOString(),
      action: String(action || ''),
      target: String(target || ''),
      summary: String(summary || ''),
    };
    await appendJsonLine(this.operatorAuditPath, entry);
    return entry;
  }
}
