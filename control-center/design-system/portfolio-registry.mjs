/**
 * Persistent Studio Portfolio Fingerprint Registry for DF Design Engine v3.0.
 * Zero external dependencies, Node >= 22 ESM. Rejects symlinks and writes atomically.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function resolveDefaultPortfolioRegistryPath() {
  return path.resolve(HERE, '..', '..', 'data', 'design-portfolio-fingerprints.json');
}

function lstatIfExists(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function normalizeEntry(dna) {
  if (!dna || typeof dna !== 'object' || Array.isArray(dna)) return null;
  const projectId = String(dna.project_id || '').trim();
  const archetype = String(dna.archetype || '').trim();
  if (!projectId || !archetype) return null;
  return {
    project_id: projectId,
    archetype,
    axes: {
      grid: { system: String(dna.axes?.grid?.system || '') },
      density: String(dna.axes?.density || ''),
      typography: { display_family: String(dna.axes?.typography?.display_family || '') },
      color: { accent_hue: Number(dna.axes?.color?.accent_hue ?? 0) },
      surfaces: { elevation_model: String(dna.axes?.surfaces?.elevation_model || '') },
    },
    portfolio_fingerprint: {
      vector_hash: String(dna.portfolio_fingerprint?.vector_hash || ''),
      max_similarity: Number(dna.portfolio_fingerprint?.max_similarity ?? 0),
    },
  };
}

export function loadPortfolioFingerprints(registryPath = '') {
  const target = path.resolve(String(registryPath || '').trim() || resolveDefaultPortfolioRegistryPath());
  try {
    const dirStat = lstatIfExists(path.dirname(target));
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
    const fileStat = lstatIfExists(target);
    if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.size > 1_048_576) return [];
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
    const list = Array.isArray(parsed?.entries) ? parsed.entries : (Array.isArray(parsed) ? parsed : []);
    return list.map(normalizeEntry).filter(Boolean);
  } catch {
    return [];
  }
}

export function registerPortfolioFingerprint(dna, registryPath = '') {
  const entry = normalizeEntry(dna);
  if (!entry) throw new Error('PORTFOLIO_INVALID_DNA_ENTRY');
  const target = path.resolve(String(registryPath || '').trim() || resolveDefaultPortfolioRegistryPath());
  const dir = path.dirname(target);

  const preDir = lstatIfExists(dir);
  if (preDir && (preDir.isSymbolicLink() || !preDir.isDirectory())) {
    throw new Error('PORTFOLIO_UNSAFE_DIR');
  }
  const preFile = lstatIfExists(target);
  if (preFile && (preFile.isSymbolicLink() || !preFile.isFile())) {
    throw new Error('PORTFOLIO_UNSAFE_TARGET');
  }

  const existing = loadPortfolioFingerprints(target).filter((e) => e.project_id !== entry.project_id);
  const next = [...existing, entry].sort((a, b) => a.project_id.localeCompare(b.project_id));
  const payload = JSON.stringify({ schemaVersion: 1, entries: next }, null, 2) + '\n';

  fs.mkdirSync(dir, { recursive: true });
  const postDir = fs.lstatSync(dir);
  if (postDir.isSymbolicLink() || !postDir.isDirectory()) {
    throw new Error('PORTFOLIO_UNSAFE_DIR');
  }
  const postFile = lstatIfExists(target);
  if (postFile && (postFile.isSymbolicLink() || !postFile.isFile())) {
    throw new Error('PORTFOLIO_UNSAFE_TARGET');
  }

  const tmp = path.join(dir, `.portfolio-fp.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeSync(fd, payload, null, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, target);
    return { ok: true, count: next.length, projectId: entry.project_id, vectorHash: entry.portfolio_fingerprint.vector_hash };
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}
