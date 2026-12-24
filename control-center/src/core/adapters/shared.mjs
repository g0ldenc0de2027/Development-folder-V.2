import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export const execFileAsync = promisify(execFile);

export const DEFAULT_CLAUDE_MODELS = [
  { id: '', label: 'Claude CLI Default (Account Setting)', tier: 'default', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'fable', label: 'fable (Alias — Latest Fable 5 • Flagship 1M)', tier: 'fable', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 (1M Context)', tier: 'fable', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-fable-5[1m]', label: 'Claude Fable 5 (1M Context)', tier: 'fable', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'opus', label: 'opus (Alias — Latest Opus)', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (1M Context)', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-4-7', label: 'Claude Opus 4.7', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'sonnet', label: 'sonnet (Alias — Latest Sonnet)', tier: 'sonnet', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (1M Context)', tier: 'sonnet', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'sonnet[1m]', label: 'Sonnet 1M (Extended Context)', tier: 'sonnet', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', tier: 'sonnet', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'haiku', label: 'haiku (Alias — Fast Haiku)', tier: 'haiku', contextWindow: 200000, maxContextWindow: 200000, supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', tier: 'haiku', contextWindow: 200000, maxContextWindow: 200000, supportedEfforts: ['low', 'medium', 'high'], visible: true },
];

export const CODEX_BASELINE_MODELS = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'gpt-6-astra', label: 'GPT-6-Astra', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'gpt-6-sol', label: 'GPT-6-Sol', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1-Terra', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'gpt-6-luna', label: 'GPT-6-Luna', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', visibility: 'list', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'o3', label: 'o3', visibility: 'list', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'o4-mini', label: 'o4-mini', visibility: 'list', supportedEfforts: ['low', 'medium', 'high'], visible: true },
];

export const ANTIGRAVITY_SUBAGENT_TIER_MODELS = [
  { id: 'pro', label: 'pro (High-Capability Subagent Tier)', tier: 'pro', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'flash', label: 'flash (Balanced Fast Subagent Tier)', tier: 'flash', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'flash_lite', label: 'flash_lite (Lightweight Tier)', tier: 'flash_lite', supportedEfforts: ['low', 'medium'], visible: true },
];

export const ANTIGRAVITY_FALLBACK_MODELS = [
  { id: '', label: 'Active IDE Model (Inherit Session)', tier: 'inherit', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Neon (High)', label: 'Gemini Neon (High)', tier: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Neon (XHigh)', label: 'Gemini Neon (XHigh)', tier: 'xhigh', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Neon (Medium)', label: 'Gemini Neon (Medium)', tier: 'medium', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Neon (Low)', label: 'Gemini Neon (Low)', tier: 'low', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Carbon (High)', label: 'Gemini Carbon (High)', tier: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Carbon (Medium)', label: 'Gemini Carbon (Medium)', tier: 'medium', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Carbon (Low)', label: 'Gemini Carbon (Low)', tier: 'low', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Helium (High)', label: 'Gemini Helium (High)', tier: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Helium (XHigh)', label: 'Gemini Helium (XHigh)', tier: 'xhigh', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Helium (Medium)', label: 'Gemini Helium (Medium)', tier: 'medium', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Helium (Low)', label: 'Gemini Helium (Low)', tier: 'low', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Hydrogen (High)', label: 'Gemini Hydrogen (High)', tier: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Hydrogen (XHigh)', label: 'Gemini Hydrogen (XHigh)', tier: 'xhigh', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Hydrogen (Medium)', label: 'Gemini Hydrogen (Medium)', tier: 'medium', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Gemini Hydrogen (Low)', label: 'Gemini Hydrogen (Low)', tier: 'low', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Orchestrator (Neon)', label: 'Orchestrator (Neon)', tier: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Orchestrator (Carbon)', label: 'Orchestrator (Carbon)', tier: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], visible: true },
  { id: 'Claude Opus 5.5 (Low)', label: 'Claude Opus 5.5 (Low)', tier: 'low', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'Claude Opus 5.5 (Medium)', label: 'Claude Opus 5.5 (Medium)', tier: 'medium', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'Claude Opus 5.5 (High)', label: 'Claude Opus 5.5 (High)', tier: 'high', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'Claude Sonnet 5.5 (Low)', label: 'Claude Sonnet 5.5 (Low)', tier: 'low', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'Claude Sonnet 5.5 (Medium)', label: 'Claude Sonnet 5.5 (Medium)', tier: 'medium', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'Claude Sonnet 5.5 (High)', label: 'Claude Sonnet 5.5 (High)', tier: 'high', supportedEfforts: ['low', 'medium', 'high'], visible: true },
  ...ANTIGRAVITY_SUBAGENT_TIER_MODELS,
];

export async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function runQuickVersion(filePath, args, timeoutMs = 3500) {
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

export async function probeCommandOnPath(cmdName) {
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

export function resolveCodexBinaryPaths() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const codexJs = path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return { codexJs, codexHome };
}

export function resolveClaudeBinaryPaths() {
  const claudeHome = path.join(os.homedir(), '.claude');
  const localBin = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return { claudeHome, localBin };
}

export function parseEffortFromLabel(label) {
  const m = /\((Low|Medium|High|XHigh|Max)\)\s*$/i.exec(String(label || ''));
  return m ? m[1].toLowerCase() : 'high';
}

export function appendCustomModels(providerModels, customSlugs = [], defaultEfforts = []) {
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

export function safeText(v) {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v).trim();
  return '';
}

export function isSafeVersionSegment(v) {
  const clean = safeText(v);
  return Boolean(clean && clean !== '.' && clean !== '..' && !clean.includes('..') && /^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(clean));
}

export function compareSemverDesc(a, b) {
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

export function hasNonEmptyCredentialValue(entry) {
  if (typeof entry === 'string') return entry.trim().length > 0;
  if (!entry || typeof entry !== 'object') return false;
  for (const field of ['key', 'token', 'access', 'apiKey', 'accessToken']) {
    const val = entry[field];
    if (typeof val === 'string' && val.trim().length > 0) return true;
  }
  return Object.values(entry).some((v) => typeof v === 'string' && v.trim().length > 0);
}
