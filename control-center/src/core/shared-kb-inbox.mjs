import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SHARED_VAULT_MANIFEST } from './shared-kb-vault.mjs';

const execFileAsync = promisify(execFile);
const INBOX_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

function resolveInboxDir(kbRoot) {
  const dirA = path.join(kbRoot, 'data', 'knowledge', 'inbox');
  const dirB = path.join(kbRoot, 'knowledge', 'inbox');
  if (fsSync.existsSync(dirA)) return dirA;
  if (fsSync.existsSync(dirB)) return dirB;
  return dirA;
}

export async function listSharedKbInboxItems(kbRoot, { limit = 50 } = {}) {
  if (!kbRoot || !fsSync.existsSync(kbRoot)) return [];
  const inboxDir = resolveInboxDir(kbRoot);
  if (!fsSync.existsSync(inboxDir)) return [];
  let entries;
  try {
    entries = await fs.readdir(inboxDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.json')) continue;
    const full = path.join(inboxDir, ent.name);
    try {
      const st = await fs.stat(full);
      if (st.size > 1024 * 1024) continue;
      const obj = JSON.parse((await fs.readFile(full, 'utf8')).replace(/^\uFEFF/, ''));
      const id = String(obj?.id || ent.name.replace(/\.json$/i, '')).trim();
      if (!INBOX_ID_RE.test(id)) continue;
      const status = String(obj?.status || 'draft').trim().toLowerCase();
      if (status !== 'draft' && status !== 'pending') continue;
      items.push({
        id,
        fileName: ent.name,
        title: String(obj?.title || id).slice(0, 140),
        kind: String(obj?.kind || 'draft'),
        author: String(obj?.author || 'unknown'),
        createdAt: String(obj?.createdAt || ''),
        sourceProjectId: String(obj?.sourceProjectId || ''),
        excerpt: String(obj?.text || '').replace(/\s+/g, ' ').slice(0, 220),
      });
      if (items.length >= Math.max(1, Math.min(100, limit))) break;
    } catch {
      // Skip malformed inbox file cleanly without crashing UI summary
    }
  }
  return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

async function findInboxFilePath(inboxDir, cleanId) {
  const direct = path.resolve(inboxDir, `${cleanId}.json`);
  const baseResolved = path.resolve(inboxDir) + path.sep;
  if (direct.startsWith(baseResolved) && fsSync.existsSync(direct)) {
    return direct;
  }
  const entries = await fs.readdir(inboxDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.json')) continue;
    const candidate = path.resolve(inboxDir, ent.name);
    if (!candidate.startsWith(baseResolved)) continue;
    try {
      const st = await fs.stat(candidate);
      if (st.size > 1024 * 1024) continue;
      const obj = JSON.parse((await fs.readFile(candidate, 'utf8')).replace(/^\uFEFF/, ''));
      const objId = String(obj?.id || ent.name.replace(/\.json$/i, '')).trim();
      if (objId === cleanId) return candidate;
    } catch {
      // Skip unreadable/corrupt inbox JSON while searching by id
    }
  }
  return '';
}

export async function triageSharedKbInboxItem({ kbRoot, id, decision, reason = '' } = {}) {
  const cleanId = String(id || '').trim();
  const cleanDecision = String(decision || '').trim().toLowerCase();
  if (!kbRoot || !fsSync.existsSync(path.join(kbRoot, SHARED_VAULT_MANIFEST))) {
    throw new Error('KB_SHARED_UNAVAILABLE');
  }
  if (!INBOX_ID_RE.test(cleanId)) {
    throw new Error('INVALID_INBOX_ITEM_ID');
  }
  if (cleanDecision !== 'accept' && cleanDecision !== 'reject') {
    throw new Error('INVALID_INBOX_DECISION');
  }

  const inboxDir = resolveInboxDir(kbRoot);
  if (!fsSync.existsSync(inboxDir)) {
    throw new Error(`INBOX_ITEM_NOT_FOUND:${cleanId}`);
  }
  const srcPath = await findInboxFilePath(inboxDir, cleanId);
  if (!srcPath) {
    throw new Error(`INBOX_ITEM_NOT_FOUND:${cleanId}`);
  }

  const raw = JSON.parse((await fs.readFile(srcPath, 'utf8')).replace(/^\uFEFF/, ''));
  const nextStatus = cleanDecision === 'accept' ? 'accepted' : 'rejected';
  const updated = {
    ...raw,
    status: nextStatus,
    triagedAtUtc: new Date().toISOString(),
    triageReason: String(reason || '').trim().slice(0, 240),
  };

  const archiveDir = path.join(inboxDir, '_triaged', nextStatus);
  await fs.mkdir(archiveDir, { recursive: true });
  const dstName = path.basename(srcPath);
  const dstPath = path.join(archiveDir, dstName);
  const tmpPath = `${dstPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  await fs.rename(tmpPath, dstPath);
  await fs.unlink(srcPath);

  return {
    ok: true,
    id: cleanId,
    decision: cleanDecision,
    status: nextStatus,
    archivedPath: path.relative(kbRoot, dstPath).split(path.sep).join('/'),
  };
}

export async function runSharedKbRebind(kbRoot) {
  if (!kbRoot) throw new Error('KB_SHARED_UNAVAILABLE');
  const full = path.resolve(kbRoot);
  const rebindPs1 = path.join(full, 'scripts', 'rebind-vault.ps1');
  if (!fsSync.existsSync(path.join(full, SHARED_VAULT_MANIFEST)) || !fsSync.existsSync(rebindPs1)) {
    throw new Error('REBIND_SCRIPT_NOT_FOUND');
  }
  const scriptsDirLstat = fsSync.lstatSync(path.dirname(rebindPs1));
  const lstat = fsSync.lstatSync(rebindPs1);
  if (scriptsDirLstat.isSymbolicLink() || lstat.isSymbolicLink()) {
    throw new Error('REBIND_SCRIPT_REPARSE_BLOCKED');
  }
  const pwshBin = process.platform === 'win32' && fsSync.existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
    ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    : 'pwsh';
  const { stdout, stderr } = await execFileAsync(
    pwshBin,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', rebindPs1, '-VaultRoot', full],
    { timeout: 45000, windowsHide: true, maxBuffer: 1024 * 1024 },
  );
  return {
    ok: true,
    vaultRoot: full,
    output: String(stdout || stderr || '').trim().slice(0, 1200),
  };
}
