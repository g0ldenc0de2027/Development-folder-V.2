/**
 * DF Design Studio v3.0 (Wave 1, T-570) — Look Ledger (SQLite WAL) & Honest Media Runtime Probe.
 * Never creates a database file on read; never returns API secret values.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { evaluateMediaProviderReadiness } from './studio-v3-core.mjs';

const LEDGER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS look_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  modality TEXT NOT NULL,
  surface_mode TEXT NOT NULL,
  archetype TEXT NOT NULL,
  material TEXT NOT NULL,
  macrostructure TEXT NOT NULL,
  display_font TEXT NOT NULL,
  accent_hue REAL NOT NULL,
  vector_hash TEXT NOT NULL,
  dna_json TEXT NOT NULL,
  created_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_look_entries_created ON look_entries(created_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_look_entries_modality ON look_entries(modality);
`;

export function resolveDefaultLookLedgerPath(dataDir = '') {
  const base = String(dataDir || '').trim();
  if (!base) return '';
  return path.join(path.resolve(base), 'design-look-ledger.sqlite');
}

function assertSafeDbPath(dbPath) {
  const resolved = path.resolve(String(dbPath || '').trim());
  if (!dbPath || !String(dbPath).trim()) throw new Error('LOOK_LEDGER_PATH_REQUIRED');
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
    throw new Error('LOOK_LEDGER_UNSAFE_SYMLINK');
  }
  return resolved;
}

export function openLookLedger(dbPath) {
  const resolved = assertSafeDbPath(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
  db.exec(LEDGER_SCHEMA_SQL);
  return db;
}

export function recordLookEntry(dbPath, dna) {
  if (!dna || typeof dna !== 'object' || Array.isArray(dna)) {
    throw new Error('LOOK_LEDGER_INVALID_DNA');
  }
  const projectId = String(dna.project_id || '').trim();
  const archetype = String(dna.archetype || '').trim();
  const material = String(dna.material || '').trim();
  const macrostructure = String(dna.macrostructure || '').trim();
  if (!projectId || !archetype || !material || !macrostructure) {
    throw new Error('LOOK_LEDGER_MISSING_FIELDS');
  }
  const modality = String(dna.modality || 'website').trim();
  const surfaceMode = String(dna.surface_mode || 'persuade').trim();
  const displayFont = String(dna.axes?.typography?.display_family || '').trim();
  const accentHue = Number(dna.axes?.color?.accent_hue ?? 0);
  const dnaJson = JSON.stringify(dna);
  const vectorHash = String(dna.portfolio_fingerprint?.vector_hash || crypto.createHash('sha256').update(dnaJson).digest('hex'));
  const identityHash = crypto.createHash('sha256').update(`${projectId}\0${modality}`).digest('hex').slice(0, 16);
  const id = `look_${identityHash}`;
  const createdAtUtc = new Date().toISOString();

  const db = openLookLedger(dbPath);
  try {
    db.prepare(`
      INSERT INTO look_entries (
        id, project_id, modality, surface_mode, archetype, material,
        macrostructure, display_font, accent_hue, vector_hash, dna_json, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        surface_mode = excluded.surface_mode,
        archetype = excluded.archetype,
        material = excluded.material,
        macrostructure = excluded.macrostructure,
        display_font = excluded.display_font,
        accent_hue = excluded.accent_hue,
        vector_hash = excluded.vector_hash,
        dna_json = excluded.dna_json,
        created_at_utc = excluded.created_at_utc
    `).run(
      id, projectId, modality, surfaceMode, archetype, material,
      macrostructure, displayFont, Number.isFinite(accentHue) ? accentHue : 0,
      vectorHash, dnaJson, createdAtUtc,
    );
    const total = Number(db.prepare('SELECT COUNT(*) AS c FROM look_entries').get()?.c ?? 0);
    return {
      ok: true,
      id,
      count: total,
      entry: {
        id,
        project_id: projectId,
        modality,
        surface_mode: surfaceMode,
        archetype,
        material,
        macrostructure,
        display_font: displayFont,
        accent_hue: Number.isFinite(accentHue) ? accentHue : 0,
        vector_hash: vectorHash,
        created_at_utc: createdAtUtc,
      },
    };
  } finally {
    db.close();
  }
}

export function listLookEntries(dbPath, { limit = 25, modality = '' } = {}) {
  const raw = String(dbPath || '').trim();
  if (!raw) return { ok: true, total: 0, entries: [], exists: false };
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved)) {
    return { ok: true, total: 0, entries: [], exists: false };
  }
  if (fs.lstatSync(resolved).isSymbolicLink()) {
    throw new Error('LOOK_LEDGER_UNSAFE_SYMLINK');
  }
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 25));
  const db = new DatabaseSync(resolved, { readOnly: true });
  try {
    const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='look_entries'").get();
    if (!hasTable) return { ok: true, total: 0, entries: [], exists: true };
    const mod = String(modality || '').trim();
    const rows = mod
      ? db.prepare('SELECT id, project_id, modality, surface_mode, archetype, material, macrostructure, display_font, accent_hue, vector_hash, created_at_utc FROM look_entries WHERE modality = ? ORDER BY created_at_utc DESC LIMIT ?').all(mod, safeLimit)
      : db.prepare('SELECT id, project_id, modality, surface_mode, archetype, material, macrostructure, display_font, accent_hue, vector_hash, created_at_utc FROM look_entries ORDER BY created_at_utc DESC LIMIT ?').all(safeLimit);
    const total = Number(db.prepare('SELECT COUNT(*) AS c FROM look_entries').get()?.c ?? 0);
    return {
      ok: true,
      exists: true,
      total,
      entries: rows.map((r) => ({
        id: r.id,
        project_id: r.project_id,
        modality: r.modality,
        surface_mode: r.surface_mode,
        archetype: r.archetype,
        material: r.material,
        macrostructure: r.macrostructure,
        display_font: r.display_font,
        accent_hue: Number(r.accent_hue),
        vector_hash: r.vector_hash,
        created_at_utc: r.created_at_utc,
        axes: {
          typography: { display_family: r.display_font },
          color: { accent_hue: Number(r.accent_hue) },
        },
      })),
    };
  } finally {
    db.close();
  }
}

const KNOWN_CLOUD_ENV_KEYS = Object.freeze([
  'OPENAI_API_KEY',
  'FAL_KEY',
  'BFL_API_KEY',
  'GOOGLE_AI_API_KEY',
  'KLING_API_KEY',
  'RUNWAYML_API_SECRET',
  'ELEVENLABS_API_KEY',
  'COMFYUI_URL',
  'LOCAL_MEDIA_ENDPOINT',
]);

const RUNTIME_CACHE_TTL_MS = 60_000;
let cachedRuntimeProbe = null;
let cachedRuntimeProbeAt = 0;

function defaultWhich(cmd) {
  try {
    const checker = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(checker, [cmd], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 800,
      windowsHide: true,
    });
    return String(out || '').trim().length > 0;
  } catch {
    return false;
  }
}

function defaultChromeExists(existsFn = fs.existsSync) {
  const candidates = process.platform === 'win32'
    ? [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]
    : [
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ];
  return candidates.some((p) => {
    try { return Boolean(existsFn(p)); } catch { return false; }
  });
}

function findExecutableOnPath(cmd, existsFn = fs.existsSync) {
  const pathRaw = String(process.env.PATH || '');
  const dirs = pathRaw.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.ps1', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${cmd}${ext}`);
      try {
        if (existsFn(candidate)) return true;
      } catch {
        // ignore unreadable PATH segment
      }
    }
  }
  return false;
}

export function probeLocalMediaRuntime({ env = process.env, existsFn = fs.existsSync, whichFn = null, hasNanoBanana = false, useCache = true } = {}) {
  const isDefaultCall = env === process.env && existsFn === fs.existsSync && whichFn === null && hasNanoBanana === false;
  if (useCache && isDefaultCall && cachedRuntimeProbe && (Date.now() - cachedRuntimeProbeAt) < RUNTIME_CACHE_TTL_MS) {
    return cachedRuntimeProbe;
  }
  const envKeys = {};
  for (const key of KNOWN_CLOUD_ENV_KEYS) {
    // Boolean presence ONLY — never expose secret values.
    envKeys[key] = Boolean(String(env?.[key] || '').trim());
  }
  const probeBin = whichFn || ((name) => findExecutableOnPath(name, existsFn));
  const hasChromeOrEdge = defaultChromeExists(existsFn) || Boolean(probeBin('chromium')) || Boolean(probeBin('google-chrome'));
  const hasMmx = Boolean(probeBin('mmx'));
  const hasFfmpeg = Boolean(probeBin('ffmpeg'));
  const probes = { hasNanoBanana: Boolean(hasNanoBanana), hasChromeOrEdge, hasMmx, hasFfmpeg, envKeys };
  const result = {
    probes,
    providers: evaluateMediaProviderReadiness(probes),
  };
  if (isDefaultCall) {
    cachedRuntimeProbe = result;
    cachedRuntimeProbeAt = Date.now();
  }
  return result;
}
