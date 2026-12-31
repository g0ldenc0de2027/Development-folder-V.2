/**
 * DF Design Studio v3.0 (Wave 3, T-572) — Safe Media Dispatch Planner & Artifact Exporter.
 * Never returns API secrets; rejects symlink output paths; writes atomically.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hardenNtfsDaclSync } from './ntfs-acl.mjs';
import { probeLocalMediaRuntime } from './look-ledger.mjs';
import { runCdpVisualGate } from './cdp-visual-gate.mjs';

export function buildMediaDispatchPlan({ photoSpec, runtime = null } = {}) {
  if (!photoSpec || typeof photoSpec !== 'object' || !photoSpec.providerPayloads) {
    return { ok: false, error: 'PHOTO_SPEC_REQUIRED' };
  }
  const rt = runtime || probeLocalMediaRuntime();
  const statusMap = new Map((rt?.providers?.items || []).map((it) => [it.id, it.status]));
  const entries = Object.keys(photoSpec.providerPayloads).map((id) => ({
    providerId: id,
    status: statusMap.get(id) || 'not_configured',
    executable: statusMap.get(id) === 'ready' || statusMap.get(id) === 'host_tool',
  }));
  const preferred = entries.find((e) => e.providerId === photoSpec.selectedProvider && e.executable)
    || entries.find((e) => e.status === 'ready')
    || entries.find((e) => e.executable)
    || null;
  return {
    ok: true,
    recommendedProvider: preferred ? preferred.providerId : '',
    recommendedStatus: preferred ? preferred.status : 'none_executable',
    entries,
  };
}

function assertSafeDir(targetDir) {
  const raw = String(targetDir || '').trim();
  if (!raw) throw new Error('EXPORT_DIR_REQUIRED');
  const resolved = path.resolve(raw);
  // Check ALL ancestor segments up to filesystem root (no fixed depth cap).
  let cur = resolved;
  while (true) {
    if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
      throw new Error('EXPORT_UNSAFE_SYMLINK');
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolved;
}

function writeAllBytes(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const written = fs.writeSync(fd, buf, offset, buf.length - offset);
    if (written <= 0) throw new Error('EXPORT_SHORT_WRITE');
    offset += written;
  }
}

function writeAtomicUtf8(filePath, content) {
  if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
    throw new Error('EXPORT_UNSAFE_SYMLINK');
  }
  const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const buf = Buffer.from(String(content), 'utf8');
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    writeAllBytes(fd, buf);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    hardenNtfsDaclSync(tmp, { fresh: true });
    fs.renameSync(tmp, filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export async function exportSocialPackArtifacts({ pack, outDir, runCdpCheck = false, cdpRunner = null } = {}) {
  if (!pack || typeof pack !== 'object' || typeof pack.htmlPreview !== 'string' || !pack.htmlPreview.trim()) {
    return { ok: false, error: 'SOCIAL_PACK_REQUIRED' };
  }
  if (pack.ok === false || pack.validation?.ok === false) {
    return { ok: false, error: 'SOCIAL_PACK_VALIDATION_FAILED' };
  }
  const actualHash = crypto.createHash('sha256').update(pack.htmlPreview, 'utf8').digest('hex');
  if (pack.exportManifest?.packHash && pack.exportManifest.packHash !== actualHash) {
    return { ok: false, error: 'SOCIAL_PACK_HASH_MISMATCH' };
  }
  const safeDir = assertSafeDir(outDir);
  fs.mkdirSync(safeDir, { recursive: true });
  // Re-verify post-mkdir to narrow TOCTOU window
  assertSafeDir(safeDir);
  const manifestPath = path.join(safeDir, 'pack.manifest.json');
  const htmlPath = path.join(safeDir, 'pack.preview.html');
  const manifestJson = JSON.stringify({ ...(pack.exportManifest || {}), packHash: actualHash }, null, 2) + '\n';

  let visualCheck = null;
  if (runCdpCheck) {
    const exec = typeof cdpRunner === 'function' ? cdpRunner : runCdpVisualGate;
    visualCheck = await exec({
      html: pack.htmlPreview,
      matrixMode: 'quick',
      surfaceMode: 'persuade',
      modality: 'social',
    });
    if (visualCheck?.status === 'FAIL') {
      return { ok: false, error: 'SOCIAL_PACK_CDP_FAILED', visualCheck };
    }
  }
  const sha256 = writeAtomicUtf8(htmlPath, pack.htmlPreview);
  writeAtomicUtf8(manifestPath, manifestJson);
  return {
    ok: true,
    manifestPath,
    htmlPath,
    sha256,
    visualCheck,
  };
}
