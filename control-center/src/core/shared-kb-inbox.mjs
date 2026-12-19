import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SHARED_VAULT_MANIFEST } from './shared-kb-vault.mjs';
import { resolvePwshExecutable } from './process-supervisor.mjs';

const execFileAsync = promisify(execFile);
const INBOX_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const MAX_INBOX_FILE_BYTES = 1024 * 1024;

function assertNoSymlinkChain(rootDir, relSegments = []) {
  const resolvedRoot = path.resolve(rootDir);
  let cur = resolvedRoot;
  const checkPath = (p) => {
    if (!fsSync.existsSync(p)) return;
    const lst = fsSync.lstatSync(p);
    if (lst.isSymbolicLink()) {
      throw new Error('VAULT_REPARSE_BLOCKED');
    }
  };
  // Check ancestors of vault root
  const driveRoot = path.parse(resolvedRoot).root;
  let anc = resolvedRoot;
  while (anc && anc !== driveRoot) {
    checkPath(anc);
    const next = path.dirname(anc);
    if (next === anc) break;
    anc = next;
  }
  for (const seg of relSegments) {
    cur = path.join(cur, seg);
    checkPath(cur);
  }
  return cur;
}

function resolveInboxDir(kbRoot) {
  const dirA = path.join(kbRoot, 'data', 'knowledge', 'inbox');
  const dirB = path.join(kbRoot, 'knowledge', 'inbox');
  if (fsSync.existsSync(dirA)) return { dir: dirA, rel: ['data', 'knowledge', 'inbox'] };
  if (fsSync.existsSync(dirB)) return { dir: dirB, rel: ['knowledge', 'inbox'] };
  return { dir: dirA, rel: ['data', 'knowledge', 'inbox'] };
}

export async function listSharedKbInboxItems(kbRoot, { limit = 50 } = {}) {
  if (!kbRoot || !fsSync.existsSync(kbRoot)) return [];
  const { dir: inboxDir, rel } = resolveInboxDir(kbRoot);
  if (!fsSync.existsSync(inboxDir)) return [];
  try {
    assertNoSymlinkChain(kbRoot, rel);
  } catch {
    return [];
  }
  const safeLimit = Math.max(1, Math.min(100, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 50));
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
      const lst = await fs.lstat(full);
      if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_INBOX_FILE_BYTES) continue;
      const obj = JSON.parse((await fs.readFile(full, 'utf8')).replace(/^\uFEFF/, ''));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      const id = String(obj.id || ent.name.replace(/\.json$/i, '')).trim();
      if (!INBOX_ID_RE.test(id)) continue;
      const status = String(obj.status || 'draft').trim().toLowerCase();
      if (status !== 'draft' && status !== 'pending') continue;
      items.push({
        id,
        fileName: ent.name,
        title: String(obj.title || id).slice(0, 140),
        kind: String(obj.kind || 'draft'),
        author: String(obj.author || 'unknown'),
        createdAt: String(obj.createdAt || ''),
        sourceProjectId: String(obj.sourceProjectId || ''),
        excerpt: String(obj.text || '').replace(/\s+/g, ' ').slice(0, 220),
      });
    } catch {
      // Skip malformed inbox file cleanly without crashing UI summary
    }
  }
  return items
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, safeLimit);
}

async function findInboxFilePath(inboxDir, cleanId) {
  const baseResolved = path.resolve(inboxDir) + path.sep;
  const entries = await fs.readdir(inboxDir, { withFileTypes: true }).catch(() => []);
  const matches = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.json')) continue;
    const candidate = path.resolve(inboxDir, ent.name);
    if (!candidate.startsWith(baseResolved)) continue;
    try {
      const lst = await fs.lstat(candidate);
      if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_INBOX_FILE_BYTES) continue;
      const obj = JSON.parse((await fs.readFile(candidate, 'utf8')).replace(/^\uFEFF/, ''));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      const objId = String(obj.id || ent.name.replace(/\.json$/i, '')).trim();
      if (objId === cleanId) matches.push(candidate);
    } catch {
      // Skip unreadable/corrupt inbox JSON while searching by id
    }
  }
  if (matches.length > 1) {
    throw new Error(`INBOX_DUPLICATE_ID:${cleanId}`);
  }
  return matches[0] || '';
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

  const { dir: inboxDir, rel } = resolveInboxDir(kbRoot);
  if (!fsSync.existsSync(inboxDir)) {
    throw new Error(`INBOX_ITEM_NOT_FOUND:${cleanId}`);
  }
  assertNoSymlinkChain(kbRoot, rel);
  const srcPath = await findInboxFilePath(inboxDir, cleanId);
  if (!srcPath) {
    throw new Error(`INBOX_ITEM_NOT_FOUND:${cleanId}`);
  }

  const raw = JSON.parse((await fs.readFile(srcPath, 'utf8')).replace(/^\uFEFF/, ''));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('INVALID_INBOX_JSON');
  }
  const curStatus = String(raw.status || 'draft').trim().toLowerCase();
  if (curStatus !== 'draft' && curStatus !== 'pending') {
    throw new Error(`INBOX_ITEM_ALREADY_TRIAGED:${cleanId}`);
  }
  const nextStatus = cleanDecision === 'accept' ? 'accepted' : 'rejected';
  const updated = {
    ...raw,
    status: nextStatus,
    triagedAtUtc: new Date().toISOString(),
    triageReason: String(reason || '').trim().slice(0, 240),
  };

  const archiveDir = path.join(inboxDir, '_triaged', nextStatus);
  await fs.mkdir(archiveDir, { recursive: true });
  assertNoSymlinkChain(kbRoot, [...rel, '_triaged', nextStatus]);
  let dstName = path.basename(srcPath);
  let dstPath = path.join(archiveDir, dstName);
  if (fsSync.existsSync(dstPath)) {
    const ext = path.extname(dstName);
    const stem = dstName.slice(0, dstName.length - ext.length);
    dstName = `${stem}-${Date.now()}${ext}`;
    dstPath = path.join(archiveDir, dstName);
  }
  const tmpPath = `${dstPath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, dstPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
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
  assertNoSymlinkChain(full, ['scripts', 'rebind-vault.ps1']);
  const lstat = fsSync.lstatSync(rebindPs1);
  if (!lstat.isFile() || lstat.isSymbolicLink()) {
    throw new Error('REBIND_SCRIPT_REPARSE_BLOCKED');
  }
  const pwshBin = resolvePwshExecutable();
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
