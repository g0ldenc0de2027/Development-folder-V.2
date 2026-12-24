import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SHARED_VAULT_MANIFEST } from './shared-kb-vault.mjs';
import { resolvePwshExecutable } from './process-supervisor.mjs';
import { timingSafeTokenMatch } from './tool-auth-policy.mjs';

const execFileAsync = promisify(execFile);
const INBOX_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const MAX_INBOX_FILE_BYTES = 1024 * 1024;
const PENDING_STATUSES = new Set(['draft', 'pending']);
const DEFAULT_STALE_CLAIM_MS = 30_000;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeConflictError(cleanId, existingStatus) {
  const err = new Error(`INBOX_TRIAGE_CONFLICT:${cleanId}:already_${existingStatus}`);
  err.code = 'INBOX_TRIAGE_CONFLICT';
  err.statusCode = 409;
  return err;
}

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

/**
 * Single source of truth for scanning and counting pending inbox items (K04).
 * Ensures vault summary counters and inbox lists always describe the exact same set.
 */
export function scanSharedKbInboxSync(kbRoot) {
  const empty = { items: [], totalMatching: 0, completedSkippedCount: 0, invalidSkippedCount: 0 };
  if (!kbRoot || !fsSync.existsSync(kbRoot)) return empty;
  const { dir: inboxDir, rel } = resolveInboxDir(kbRoot);
  if (!fsSync.existsSync(inboxDir)) return empty;
  try {
    assertNoSymlinkChain(kbRoot, rel);
  } catch {
    return empty;
  }
  let entries;
  try {
    entries = fsSync.readdirSync(inboxDir, { withFileTypes: true });
  } catch {
    return empty;
  }
  const items = [];
  let completedSkippedCount = 0;
  let invalidSkippedCount = 0;
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.json')) continue;
    const full = path.join(inboxDir, ent.name);
    try {
      const lst = fsSync.lstatSync(full);
      if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_INBOX_FILE_BYTES) {
        invalidSkippedCount += 1;
        continue;
      }
      const obj = JSON.parse(fsSync.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        invalidSkippedCount += 1;
        continue;
      }
      const id = String(obj.id || ent.name.replace(/\.json$/i, '')).trim();
      if (!INBOX_ID_RE.test(id)) {
        invalidSkippedCount += 1;
        continue;
      }
      const status = String(obj.status || 'draft').trim().toLowerCase();
      if (!PENDING_STATUSES.has(status)) {
        completedSkippedCount += 1;
        continue;
      }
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
      invalidSkippedCount += 1;
    }
  }
  items.sort((a, b) => (
    String(b.createdAt).localeCompare(String(a.createdAt))
    || String(a.id).localeCompare(String(b.id))
    || String(a.fileName).localeCompare(String(b.fileName))
  ));
  return {
    items,
    totalMatching: items.length,
    completedSkippedCount,
    invalidSkippedCount,
  };
}

export async function listSharedKbInboxPage(kbRoot, { limit = 50, cursor = '' } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 50));
  const rawOffset = typeof cursor === 'string' && /^\d+$/.test(cursor.trim()) ? Number.parseInt(cursor.trim(), 10) : 0;
  const scanned = scanSharedKbInboxSync(kbRoot);
  const start = Math.max(0, Math.min(scanned.totalMatching, rawOffset));
  const pageItems = scanned.items.slice(start, start + safeLimit);
  const nextOffset = start + pageItems.length;
  return {
    items: pageItems,
    totalMatching: scanned.totalMatching,
    displayedCount: pageItems.length,
    nextCursor: nextOffset < scanned.totalMatching ? String(nextOffset) : null,
    completedSkippedCount: scanned.completedSkippedCount,
    invalidSkippedCount: scanned.invalidSkippedCount,
  };
}

export async function listSharedKbInboxItems(kbRoot, { limit = 50 } = {}) {
  const page = await listSharedKbInboxPage(kbRoot, { limit });
  return page.items;
}

async function readDecisionRecord(inboxDir, cleanId) {
  const decisionPath = path.join(inboxDir, '_triaged', '_decisions', `${cleanId}.json`);
  try {
    const raw = JSON.parse((await fs.readFile(decisionPath, 'utf8')).replace(/^\uFEFF/, ''));
    if (raw && typeof raw === 'object' && (raw.status === 'accepted' || raw.status === 'rejected')) {
      return raw;
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      // Transient Windows read error or corrupt decision record: ignore here and fall through safely.
    }
  }
  return null;
}

async function findLegacyArchivedDecision(kbRoot, inboxDir, cleanId) {
  for (const status of ['accepted', 'rejected']) {
    const dir = path.join(inboxDir, '_triaged', status);
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.json')) continue;
      const stem = ent.name.replace(/\.json$/i, '');
      if (stem !== cleanId) continue;
      const full = path.join(dir, ent.name);
      try {
        const lst = await fs.lstat(full);
        if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_INBOX_FILE_BYTES) continue;
        const obj = JSON.parse((await fs.readFile(full, 'utf8')).replace(/^\uFEFF/, ''));
        const objId = String(obj?.id || stem).trim();
        if (objId === cleanId) {
          return {
            id: cleanId,
            eventId: '',
            version: 1,
            decision: status === 'accepted' ? 'accept' : 'reject',
            status,
            archivedPath: path.relative(kbRoot, full).split(path.sep).join('/'),
            triagedAtUtc: String(obj?.triagedAtUtc || ''),
            reason: String(obj?.triageReason || ''),
          };
        }
      } catch {}
    }
  }
  return null;
}

async function getExistingDecision(kbRoot, inboxDir, cleanId) {
  return (await readDecisionRecord(inboxDir, cleanId)) || (await findLegacyArchivedDecision(kbRoot, inboxDir, cleanId));
}

async function writeArchiveFileAtomic(kbRoot, inboxDir, nextStatus, origName, payloadObj) {
  const archiveDir = path.join(inboxDir, '_triaged', nextStatus);
  await fs.mkdir(archiveDir, { recursive: true });
  let dstName = origName;
  let dstPath = path.join(archiveDir, dstName);
  if (fsSync.existsSync(dstPath)) {
    // Recovery may already have published this exact decision while the
    // winning writer was waiting for its decision file to close.
    const info = await fs.lstat(dstPath);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('INVALID_ARCHIVE_TARGET');
    const expected = JSON.stringify(payloadObj, null, 2) + '\n';
    if (info.size === Buffer.byteLength(expected) && (await fs.readFile(dstPath, 'utf8')) === expected) {
      return path.relative(kbRoot, dstPath).split(path.sep).join('/');
    }
    const ext = path.extname(dstName);
    const stem = dstName.slice(0, dstName.length - ext.length);
    dstName = `${stem}-${randomBytes(4).toString('hex')}${ext}`;
    dstPath = path.join(archiveDir, dstName);
  }
  const tmpPath = `${dstPath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(payloadObj, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, dstPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
  return path.relative(kbRoot, dstPath).split(path.sep).join('/');
}

async function appendTriageJournal(inboxDir, entry) {
  const journalDir = path.join(inboxDir, '_triaged');
  await fs.mkdir(journalDir, { recursive: true });
  const journalPath = path.join(journalDir, 'triage-journal.jsonl');
  await fs.appendFile(journalPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export async function recoverStaleInboxClaims(kbRoot, { staleMs = DEFAULT_STALE_CLAIM_MS } = {}) {
  if (!kbRoot || !fsSync.existsSync(kbRoot)) return { recovered: 0, finalized: 0 };
  const { dir: inboxDir, rel } = resolveInboxDir(kbRoot);
  const claimingDir = path.join(inboxDir, '_claiming');
  if (!fsSync.existsSync(claimingDir)) return { recovered: 0, finalized: 0 };
  try {
    assertNoSymlinkChain(kbRoot, [...rel, '_claiming']);
  } catch {
    return { recovered: 0, finalized: 0 };
  }
  const now = Date.now();
  const entries = await fs.readdir(claimingDir, { withFileTypes: true }).catch(() => []);
  let recovered = 0;
  let finalized = 0;
  for (const ent of entries) {
    // Legacy claims are flat. New leases age from acquisition, not draft mtime.
    let original = ent.name;
    let leaseDir;
    let acquiredAt;
    if (ent.isDirectory() && /^lease-[a-f0-9]{24}$/.test(ent.name)) {
      leaseDir = path.join(claimingDir, ent.name);
      const lease = await fs.lstat(leaseDir).catch(() => null);
      if (!lease?.isDirectory() || lease.isSymbolicLink()) continue;
      acquiredAt = lease.mtimeMs;
      const files = await fs.readdir(leaseDir).catch(() => null);
      if (!files) continue;
      if (!files.length && now - acquiredAt >= staleMs) await fs.rmdir(leaseDir).catch(() => {});
      if (files.length !== 1) continue;
      original = files[0];
    } else if (!ent.isFile()) continue;
    if (!original.toLowerCase().endsWith('.json')) continue;
    const claimPath = path.join(leaseDir || claimingDir, original);
    let lst;
    try {
      lst = await fs.lstat(claimPath);
      if (lst.isSymbolicLink() || !lst.isFile()) continue;
    } catch {
      continue;
    }
    let obj = null;
    try {
      obj = JSON.parse((await fs.readFile(claimPath, 'utf8')).replace(/^\uFEFF/, ''));
    } catch {}
    const objId = obj && typeof obj === 'object' ? String(obj.id || original.replace(/\.json$/i, '')).trim() : '';
    const existing = objId && INBOX_ID_RE.test(objId) ? await readDecisionRecord(inboxDir, objId) : null;
    if (existing) {
      const expectedArchive = existing.archivedPath ? path.join(kbRoot, ...existing.archivedPath.split('/')) : '';
      if (expectedArchive && !fsSync.existsSync(expectedArchive) && obj && typeof obj === 'object') {
        const repaired = {
          ...obj,
          status: existing.status,
          triagedAtUtc: existing.triagedAtUtc || new Date().toISOString(),
          triageReason: existing.reason || '',
          triageEventId: existing.eventId || '',
        };
        await fs.mkdir(path.dirname(expectedArchive), { recursive: true });
        const tmp = `${expectedArchive}.${randomBytes(4).toString('hex')}.tmp`;
        await fs.writeFile(tmp, `${JSON.stringify(repaired, null, 2)}\n`, 'utf8');
        await fs.rename(tmp, expectedArchive).catch(() => fs.unlink(tmp).catch(() => {}));
      }
      await fs.unlink(claimPath).catch(() => {});
      if (leaseDir) await fs.rmdir(leaseDir).catch(() => {});
      finalized += 1;
      continue;
    }
    if (now - (acquiredAt ?? lst.mtimeMs) >= staleMs) {
      const restorePath = path.join(inboxDir, original);
      if (!fsSync.existsSync(restorePath)) {
        try {
          await fs.rename(claimPath, restorePath);
          if (leaseDir) await fs.rmdir(leaseDir).catch(() => {});
          recovered += 1;
        } catch {}
      }
    }
  }
  return { recovered, finalized };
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
    } catch {}
  }
  if (matches.length > 1) {
    throw new Error(`INBOX_DUPLICATE_ID:${cleanId}`);
  }
  return matches[0] || '';
}

async function awaitWinnerDecision(kbRoot, inboxDir, cleanId, cleanDecision) {
  for (let i = 0; i < 120; i++) {
    const existing = await getExistingDecision(kbRoot, inboxDir, cleanId);
    if (existing) {
      if (existing.decision === cleanDecision) {
        return {
          ok: true,
          id: cleanId,
          decision: cleanDecision,
          status: existing.status,
          archivedPath: existing.archivedPath,
          eventId: existing.eventId || '',
          version: existing.version || 1,
          idempotent: true,
        };
      }
      throw makeConflictError(cleanId, existing.status);
    }
    await sleepMs(15 + Math.floor(Math.random() * 20));
  }
  return null;
}

export async function triageSharedKbInboxItem({ kbRoot, id, decision, reason = '', callerToken = '', expectedToken = '', requireAuth = false } = {}) {
  if (requireAuth || expectedToken) {
    if (!callerToken || !expectedToken || !timingSafeTokenMatch(callerToken, expectedToken)) {
      const err = new Error('INBOX_TRIAGE_UNAUTHORIZED');
      err.code = 'INBOX_TRIAGE_UNAUTHORIZED';
      err.statusCode = 401;
      throw err;
    }
  }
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
  await recoverStaleInboxClaims(kbRoot);

  const prior = await getExistingDecision(kbRoot, inboxDir, cleanId);
  if (prior) {
    if (prior.decision === cleanDecision) {
      return {
        ok: true,
        id: cleanId,
        decision: cleanDecision,
        status: prior.status,
        archivedPath: prior.archivedPath,
        eventId: prior.eventId || '',
        version: prior.version || 1,
        idempotent: true,
      };
    }
    throw makeConflictError(cleanId, prior.status);
  }

  const srcPath = await findInboxFilePath(inboxDir, cleanId);
  if (!srcPath) {
    const resolved = await awaitWinnerDecision(kbRoot, inboxDir, cleanId, cleanDecision);
    if (resolved) return resolved;
    throw new Error(`INBOX_ITEM_NOT_FOUND:${cleanId}`);
  }

  const claimingDir = path.join(inboxDir, '_claiming');
  await fs.mkdir(claimingDir, { recursive: true });
  assertNoSymlinkChain(kbRoot, [...rel, '_claiming']);
  const origName = path.basename(srcPath);
  const leaseDir = path.join(claimingDir, 'lease-' + randomBytes(12).toString('hex'));
  await fs.mkdir(leaseDir);
  try {
    return await finishInboxClaim({ kbRoot, inboxDir, cleanId, cleanDecision, srcPath, origName, leaseDir, rel, reason });
  } finally {
    // Never recursively remove an unfinished claim. Recovery needs its payload.
    await fs.rmdir(leaseDir).catch(() => {});
  }
}

async function finishInboxClaim({ kbRoot, inboxDir, cleanId, cleanDecision, srcPath, origName, leaseDir, rel, reason }) {
  const claimPath = path.join(leaseDir, origName);

  let claimed = false;
  try {
    await fs.rename(srcPath, claimPath);
    claimed = true;
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'EEXIST' || err?.code === 'EPERM' || err?.code === 'EBUSY') {
      const resolved = await awaitWinnerDecision(kbRoot, inboxDir, cleanId, cleanDecision);
      if (resolved) return resolved;
      if (err?.code === 'ENOENT') throw new Error(`INBOX_ITEM_NOT_FOUND:${cleanId}`);
    }
    throw err;
  }

  if (!claimed) throw new Error(`INBOX_ITEM_NOT_FOUND:${cleanId}`);

  let raw;
  try {
    raw = JSON.parse((await fs.readFile(claimPath, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err?.code === 'ENOENT') {
      const resolved = await awaitWinnerDecision(kbRoot, inboxDir, cleanId, cleanDecision);
      if (resolved) return resolved;
    }
    throw err;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    await fs.rename(claimPath, srcPath).catch(() => {});
    throw new Error('INVALID_INBOX_JSON');
  }
  const curStatus = String(raw.status || 'draft').trim().toLowerCase();
  if (!PENDING_STATUSES.has(curStatus)) {
    await fs.rename(claimPath, srcPath).catch(() => {});
    throw new Error(`INBOX_ITEM_ALREADY_TRIAGED:${cleanId}`);
  }

  const nextStatus = cleanDecision === 'accept' ? 'accepted' : 'rejected';
  const eventId = randomUUID();
  const triagedAtUtc = new Date().toISOString();
  const cleanReason = String(reason || '').trim().slice(0, 240);
  const decisionsDir = path.join(inboxDir, '_triaged', '_decisions');
  await fs.mkdir(decisionsDir, { recursive: true });
  assertNoSymlinkChain(kbRoot, [...rel, '_triaged', '_decisions']);
  const decisionPath = path.join(decisionsDir, `${cleanId}.json`);
  const archiveDir = path.join(inboxDir, '_triaged', nextStatus);
  await fs.mkdir(archiveDir, { recursive: true });
  assertNoSymlinkChain(kbRoot, [...rel, '_triaged', nextStatus]);
  const plannedRelArchive = path.relative(kbRoot, path.join(archiveDir, origName)).split(path.sep).join('/');

  const decisionRecord = {
    id: cleanId,
    eventId,
    version: 1,
    decision: cleanDecision,
    status: nextStatus,
    archivedPath: plannedRelArchive,
    triagedAtUtc,
    reason: cleanReason,
  };

  let handle;
  try {
    handle = await fs.open(decisionPath, 'wx');
    await handle.writeFile(`${JSON.stringify(decisionRecord, null, 2)}\n`, 'utf8');
    await handle.close();
    handle = null;
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    if (err?.code === 'EEXIST') {
      await fs.unlink(claimPath).catch(() => {});
      const resolved = await awaitWinnerDecision(kbRoot, inboxDir, cleanId, cleanDecision);
      if (resolved) return resolved;
      throw makeConflictError(cleanId, nextStatus);
    }
    await fs.rename(claimPath, srcPath).catch(() => {});
    throw err;
  }

  const updated = {
    ...raw,
    status: nextStatus,
    triagedAtUtc,
    triageReason: cleanReason,
    triageEventId: eventId,
  };
  const archivedPath = await writeArchiveFileAtomic(kbRoot, inboxDir, nextStatus, origName, updated);
  await appendTriageJournal(inboxDir, {
    eventId,
    version: 1,
    id: cleanId,
    decision: cleanDecision,
    status: nextStatus,
    archivedPath,
    triagedAtUtc,
    reason: cleanReason,
  });
  await fs.unlink(claimPath).catch(() => {});

  return {
    ok: true,
    id: cleanId,
    decision: cleanDecision,
    status: nextStatus,
    archivedPath,
    eventId,
    version: 1,
    idempotent: false,
  };
}

export async function runSharedKbRebind(kbRoot, { expectedSha256 = '' } = {}) {
  if (!kbRoot) throw new Error('KB_SHARED_UNAVAILABLE');
  const full = path.resolve(kbRoot);
  const manifestPath = path.join(full, SHARED_VAULT_MANIFEST);
  const rebindPs1 = path.join(full, 'scripts', 'rebind-vault.ps1');
  if (!fsSync.existsSync(manifestPath) || !fsSync.existsSync(rebindPs1)) {
    throw new Error('REBIND_SCRIPT_NOT_FOUND');
  }
  assertNoSymlinkChain(full, ['scripts', 'rebind-vault.ps1']);
  const lstat = fsSync.lstatSync(rebindPs1);
  if (!lstat.isFile() || lstat.isSymbolicLink()) {
    throw new Error('REBIND_SCRIPT_REPARSE_BLOCKED');
  }
  let manifestPin = '';
  try {
    const manifestObj = JSON.parse(fsSync.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
    if (typeof manifestObj?.rebindScriptSha256 === 'string') {
      manifestPin = manifestObj.rebindScriptSha256.trim().toLowerCase();
    }
  } catch { /* manifest validation handled elsewhere */ }
  const requiredSha = String(expectedSha256 || manifestPin || '').trim().toLowerCase();
  if (requiredSha) {
    if (!/^[0-9a-f]{64}$/.test(requiredSha)) {
      throw new Error('REBIND_SCRIPT_INTEGRITY_FAILED');
    }
    const actualSha = createHash('sha256').update(fsSync.readFileSync(rebindPs1)).digest('hex');
    if (actualSha !== requiredSha) {
      throw new Error('REBIND_SCRIPT_INTEGRITY_FAILED');
    }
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
