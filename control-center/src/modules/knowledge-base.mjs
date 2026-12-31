import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../core/config-store.mjs';
import { runDfCli } from '../core/df-runner.mjs';
import { inspectGitWorktreeState } from '../core/worktree-guard.mjs';
import { computeIdfBacklinks, detectKbContradictions, scanCatalogContradictions } from '../core/kb-contradiction-guard.mjs';
import {
  formatOnelineScan,
  hybridRankCatalogRecords,
  quotaRoundRobinByBlockType,
} from '../core/kb-hybrid-search.mjs';
import {
  applySleepConsolidation,
  combineDecisionSafe,
  createPointerReceipt,
  packIndependentBatches,
  planSleepConsolidation,
  rescueCompactCoverage,
  shouldTriggerSleepConsolidation,
  undoSleepConsolidation,
  verifyPointerReceipt,
} from '../core/kb-provenance-consolidation.mjs';
import {
  clearSharedKbBinding,
  discoverCandidateSharedKbVaults,
  inspectSharedKbVault,
  pickFolderNativeWindows,
  readWorkspaceRootsSync,
  saveSharedKbBinding,
} from '../core/shared-kb-vault.mjs';
import {
  listSharedKbInboxPage,
  runSharedKbRebind,
  triageSharedKbInboxItem,
} from '../core/shared-kb-inbox.mjs';
import {
  buildCompactSearchProjection,
  planAndApplyOwnerRepair,
  reduceHybridSearchPaginationState,
  runProgressiveMemorySearch,
  validateStrictObservationEvent,
} from '../core/wave-c-progressive-memory.mjs';

async function countFilesInDir(dirPath, extFilter = '') {
  if (!dirPath) return 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && (!extFilter || e.name.toLowerCase().endsWith(extFilter))).length;
  } catch {
    return 0;
  }
}

const LOCAL_RECORD_ID_RE = /^[a-z][a-z0-9-]{2,63}$/;
const LOCAL_RECORD_PATH_RE = /^knowledge\/records\/[a-z0-9][a-z0-9-]*\.md$/;
const SAFE_ENTITY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,119}$/;
const MAX_LOCAL_READ_BYTES = 65536;
const MAX_LOCAL_FILE_BYTES = 2 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;

function sliceUtf8Boundary(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end);
}

async function readAndHashLocalRecord(filePath) {
  const st = await fs.stat(filePath);
  if (!st.isFile() || st.size > MAX_LOCAL_FILE_BYTES) {
    throw new Error('LOCAL_KB_RECORD_TOO_LARGE');
  }
  const hasher = crypto.createHash('sha256');
  const previewChunks = [];
  let previewBytes = 0;
  let totalBytes = 0;
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_LOCAL_FILE_BYTES) {
      stream.destroy();
      throw new Error('LOCAL_KB_RECORD_TOO_LARGE');
    }
    hasher.update(chunk);
    if (previewBytes < MAX_LOCAL_READ_BYTES) {
      const remaining = MAX_LOCAL_READ_BYTES - previewBytes;
      const take = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      previewChunks.push(take);
      previewBytes += take.length;
    }
  }
  const previewBuf = Buffer.concat(previewChunks, previewBytes);
  const truncated = totalBytes > MAX_LOCAL_READ_BYTES;
  const safeBuf = truncated ? sliceUtf8Boundary(previewBuf, MAX_LOCAL_READ_BYTES) : previewBuf;
  return {
    sha256: hasher.digest('hex'),
    totalBytes,
    truncated,
    content: safeBuf.toString('utf8').replace(/^\uFEFF/, ''),
  };
}

const BODY_CACHE_MAX = 128;
const MAX_BODY_LOAD_RECORDS = 64;
const localBodyCache = new Map();

async function loadLocalKbBodies(v2Root, records, existingBodies = new Map()) {
  const out = new Map(existingBodies);
  if (!v2Root || !Array.isArray(records) || records.length === 0) return out;
  let realRecordsDir;
  try {
    realRecordsDir = await fs.realpath(path.join(v2Root, 'knowledge', 'records'));
  } catch {
    return out;
  }
  const normalizedBase = realRecordsDir.endsWith(path.sep) ? realRecordsDir : `${realRecordsDir}${path.sep}`;
  const queue = records
    .filter((r) => r?.id && r.status === 'accepted' && !out.has(r.id))
    .slice(0, MAX_BODY_LOAD_RECORDS);

  const loadOne = async (r) => {
    const relPath = String(r.path || '');
    const expectedSha = String(r.contentSha256 || '').trim().toLowerCase();
    if (!LOCAL_RECORD_PATH_RE.test(relPath) || !SHA256_RE.test(expectedSha)) return;
    try {
      const candidate = path.resolve(v2Root, relPath);
      const realCandidate = await fs.realpath(candidate);
      if (!realCandidate.toLowerCase().startsWith(normalizedBase.toLowerCase())) return;
      const st = await fs.stat(realCandidate);
      if (!st.isFile()) return;
      const cacheKey = `${realCandidate}|${expectedSha}`;
      const cached = localBodyCache.get(cacheKey);
      if (cached !== undefined && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs && cached.ino === st.ino) {
        localBodyCache.delete(cacheKey);
        localBodyCache.set(cacheKey, cached);
        out.set(r.id, cached.content);
        return;
      }
      if (cached !== undefined) {
        localBodyCache.delete(cacheKey);
      }
      const { sha256, content } = await readAndHashLocalRecord(realCandidate);
      if (sha256 !== expectedSha) return;
      if (localBodyCache.size >= BODY_CACHE_MAX) {
        localBodyCache.delete(localBodyCache.keys().next().value);
      }
      localBodyCache.set(cacheKey, { content, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino });
      out.set(r.id, content);
    } catch {
      /* skip unreadable or unverified sibling record */
    }
  };

  for (let i = 0; i < queue.length; i += 8) {
    await Promise.all(queue.slice(i, i + 8).map(loadOne));
  }
  return out;
}

const KIND_ORDER = Object.freeze({
  'mental-model': 0,
  decision: 1,
  lesson: 2,
  reference: 3,
  research: 4,
  observation: 5,
  fact: 6,
  experience: 7,
  recipe: 8,
});

function classifyFreshness(recheckAfter, nowMs = Date.now()) {
  if (!recheckAfter) return 'unverified';
  const ts = Date.parse(String(recheckAfter));
  if (!Number.isFinite(ts)) return 'unverified';
  return nowMs >= ts ? 'stale' : 'fresh';
}

function summarizeLocalKbCatalog(localCatalog, nowMs = Date.now()) {
  const localRecords = Array.isArray(localCatalog?.records) ? localCatalog.records : [];
  const byKindRaw = {};
  const entityMeta = new Map();
  const entityRecords = new Map();
  const entityRelCount = new Map();
  let acceptedCount = 0;
  let draftCount = 0;
  let freshCount = 0;
  let staleCount = 0;
  let unverifiedCount = 0;
  let connectedCount = 0;
  let relationsCount = 0;
  let nextRecheckMs = Infinity;
  let nextRecheckUtc = null;

  const compactRecords = [];
  for (const r of localRecords) {
    if (r?.status === 'accepted') acceptedCount += 1;
    else if (r?.status === 'draft') draftCount += 1;
    const kind = String(r?.kind || 'other');
    byKindRaw[kind] = (byKindRaw[kind] || 0) + 1;

    const ents = Array.isArray(r?.entities) ? r.entities : [];
    const rels = Array.isArray(r?.relations) ? r.relations : [];
    relationsCount += rels.length;
    if (ents.length > 0 || rels.length > 0) connectedCount += 1;

    for (const ent of ents) {
      const eid = String(ent?.id || '').trim();
      if (!eid) continue;
      const eType = String(ent?.type || '');
      const eLabel = String(ent?.label || eid);
      if (!entityMeta.has(eid)) {
        entityMeta.set(eid, { id: eid, type: eType, label: eLabel });
      } else {
        const cur = entityMeta.get(eid);
        if (!cur.type && eType) cur.type = eType;
        if (cur.label === eid && eLabel && eLabel !== eid) cur.label = eLabel;
      }
      if (!entityRecords.has(eid)) entityRecords.set(eid, new Set());
      entityRecords.get(eid).add(String(r.id || ''));
    }
    for (const rel of rels) {
      for (const end of ['from', 'to']) {
        const eid = String(rel?.[end] || '').trim();
        if (!eid) continue;
        if (!entityMeta.has(eid)) {
          entityMeta.set(eid, { id: eid, type: '', label: eid });
        }
        if (!entityRecords.has(eid)) entityRecords.set(eid, new Set());
        entityRecords.get(eid).add(String(r.id || ''));
        entityRelCount.set(eid, (entityRelCount.get(eid) || 0) + 1);
      }
    }

    const freshnessStatus = classifyFreshness(r?.recheckAfter, nowMs);
    if (freshnessStatus === 'fresh') freshCount += 1;
    else if (freshnessStatus === 'stale') staleCount += 1;
    else unverifiedCount += 1;
    if (r?.recheckAfter) {
      const ms = Date.parse(String(r.recheckAfter));
      if (Number.isFinite(ms) && ms < nextRecheckMs) {
        nextRecheckMs = ms;
        nextRecheckUtc = new Date(ms).toISOString();
      }
    }

    compactRecords.push({
      id: String(r?.id || ''),
      kind,
      title: String(r?.title || r?.id || ''),
      status: String(r?.status || ''),
      freshnessStatus,
      recheckAfter: r?.recheckAfter || null,
      entitiesCount: ents.length,
      relationsCount: rels.length,
    });
  }

  const byKind = {};
  for (const k of Object.keys(byKindRaw).sort()) byKind[k] = byKindRaw[k];

  const topEntities = [...entityMeta.values()]
    .map((m) => ({
      ...m,
      recordCount: entityRecords.get(m.id)?.size || 0,
      relationCount: entityRelCount.get(m.id) || 0,
    }))
    .sort((a, b) => (b.recordCount - a.recordCount) || (b.relationCount - a.relationCount) || a.id.localeCompare(b.id))
    .slice(0, 12);

  compactRecords.sort((a, b) => {
    const ka = KIND_ORDER[a.kind] ?? 99;
    const kb = KIND_ORDER[b.kind] ?? 99;
    return (ka - kb) || a.id.localeCompare(b.id);
  });

  const totalRecords = localRecords.length;
  const coveragePct = totalRecords === 0 ? 0 : Math.round((connectedCount * 1000) / totalRecords) / 10;

  return {
    configured: Boolean(localCatalog),
    schemaVersion: localCatalog?.schemaVersion || 1,
    totalRecords,
    acceptedCount,
    draftCount,
    byKind,
    graph: {
      entitiesCount: entityMeta.size,
      relationsCount,
      coveragePct,
      orphanCount: totalRecords - connectedCount,
      topEntities,
    },
    freshness: {
      freshCount,
      staleCount,
      unverifiedCount,
      nextRecheckUtc,
    },
    contradictions: scanCatalogContradictions(localRecords, { maxPairs: 8 }),
    records: compactRecords,
  };
}

async function readLocalKbRecord(v2Root, recordId) {
  if (!LOCAL_RECORD_ID_RE.test(recordId)) {
    throw new Error('INVALID_LOCAL_RECORD_ID');
  }
  if (!v2Root) {
    throw new Error('LOCAL_KB_UNAVAILABLE');
  }
  const catalog = await readJsonSafe(path.join(v2Root, 'knowledge', 'catalog.json'), null);
  const records = Array.isArray(catalog?.records) ? catalog.records : [];
  const rec = records.find((r) => r?.id === recordId);
  if (!rec) {
    throw new Error('LOCAL_KB_RECORD_NOT_FOUND');
  }
  const relPath = String(rec.path || '');
  if (!LOCAL_RECORD_PATH_RE.test(relPath)) {
    throw new Error('LOCAL_KB_PATH_TRAVERSAL');
  }
  const recordsDir = path.join(v2Root, 'knowledge', 'records');
  const candidate = path.resolve(v2Root, relPath);
  const realRecordsDir = await fs.realpath(recordsDir);
  const realCandidate = await fs.realpath(candidate);
  const normalizedBase = realRecordsDir.endsWith(path.sep) ? realRecordsDir : `${realRecordsDir}${path.sep}`;
  if (!realCandidate.toLowerCase().startsWith(normalizedBase.toLowerCase())) {
    throw new Error('LOCAL_KB_PATH_TRAVERSAL');
  }
  const expectedSha = String(rec.contentSha256 || '').trim().toLowerCase();
  const { sha256, totalBytes, truncated, content } = await readAndHashLocalRecord(realCandidate);
  if (!SHA256_RE.test(expectedSha) || sha256 !== expectedSha) {
    throw new Error('LOCAL_KB_HASH_MISMATCH');
  }

  const contentById = await loadLocalKbBodies(v2Root, records, new Map([[rec.id, content]]));
  const backlinks = computeIdfBacklinks(
    records,
    { ...rec, body: content },
    { contentById },
  );
  const allContradictions = detectKbContradictions(
    records,
    { ...rec, body: content },
    { maxFindings: 100, contentById },
  );
  const contradictions = allContradictions.slice(0, 10);
  const contradictionsTotal = allContradictions.length;
  const contradictionsTruncated = allContradictions.length > contradictions.length;

  return {
    ok: true,
    action: 'local_read',
    recordTrust: 'untrusted',
    record: {
      id: String(rec.id),
      kind: String(rec.kind || ''),
      title: String(rec.title || rec.id),
      status: String(rec.status || ''),
      scope: String(rec.scope || 'project'),
      classification: String(rec.classification || 'internal'),
      path: relPath,
      contentSha256: expectedSha,
      recheckAfter: rec.recheckAfter || null,
      freshnessStatus: classifyFreshness(rec.recheckAfter),
      entities: Array.isArray(rec.entities) ? rec.entities : [],
      relations: Array.isArray(rec.relations) ? rec.relations : [],
      derivedFrom: Array.isArray(rec.derivedFrom) ? rec.derivedFrom : [],
    },
    content,
    truncated,
    bytes: totalBytes,
    backlinks,
    contradictions,
    contradictionsTotal,
    contradictionsTruncated,
  };
}

export function createKnowledgeBaseModule() {
  let lastKbResult = null;

  return {
    id: 'knowledge-base',
    tools: [
      {
        name: 'app_kb_action',
        title: 'Knowledge Base Search, Index, Reflect, or Portable Shared Vault Management',
        description: 'Executes df kb recall/reflect/index and manages portable Shared KB vault (.kb-vault.json) connection.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: [
                'recall',
                'reflect',
                'local_read',
                'graph',
                'radar',
                'brief',
                'contradiction_check',
                'rebuild_index',
                'vault_inspect',
                'vault_connect',
                'vault_disconnect',
                'vault_pick_folder',
                'vault_discover',
                'vault_rebind',
                'inbox_list',
                'inbox_triage',
                'promote',
                'hybrid_recall',
                'sleep_consolidate',
                'verify_receipt',
                'compact_rescue',
              ],
            },
            query: { type: 'string', maxLength: 500 },
            entityId: { type: 'string' },
            maxDepth: { type: 'integer', minimum: 1, maximum: 3 },
            includeDrafts: { type: 'boolean' },
            includeShared: { type: 'boolean' },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            cursor: { type: 'string', pattern: '^\\d{0,10}$' },
            path: { type: 'string' },
            id: { type: 'string' },
            recordId: { type: 'string' },
            dryRun: { type: 'boolean' },
            decision: { type: 'string', enum: ['accept', 'reject'] },
            reason: { type: 'string' },
            allowProjectSwitch: { type: 'boolean' },
            mode: { type: 'string', enum: ['preview', 'apply', 'undo', 'runs'] },
            format: { type: 'string', enum: ['full', 'oneline'] },
            runId: { type: 'string', maxLength: 80 },
            changedSinceTidy: { type: 'integer', minimum: 0, maximum: 100000 },
            maxTopicsPerRun: { type: 'integer', minimum: 1, maximum: 100 },
            clauses: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 600 } },
            compactedText: { type: 'string', maxLength: 16000 },
            receipt: { type: 'object', additionalProperties: true },
            turns: { type: 'array', maxItems: 200, items: { type: 'object', additionalProperties: true } },
            sourceId: { type: 'string', maxLength: 120 },
            startTurn: { type: 'integer', minimum: 0 },
            endTurn: { type: 'integer', minimum: 0 },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');

          if (action === 'vault_inspect') {
            const target = String(args?.path || '').trim();
            const expectedId = args?.allowProjectSwitch === true ? '' : String(roots.sharedKbAnchor?.expectedProjectId || '').trim();
            return inspectSharedKbVault(target, {
              expectedProjectId: expectedId,
              devFolderRoot: roots.devFolderRoot || '',
            });
          }

          if (action === 'vault_discover') {
            const candidates = discoverCandidateSharedKbVaults({
              anchor: roots.sharedKbAnchor || null,
              devFolderRoot: roots.devFolderRoot || '',
              currentRoot: roots.kbRoot || '',
              recent: roots.recentSharedKbs || [],
            });
            roots.kbCandidates = candidates;
            return { ok: true, candidates };
          }

          if (action === 'vault_pick_folder') {
            const picked = await pickFolderNativeWindows(String(args?.path || roots.kbRoot || roots.devFolderRoot || ''));
            if (picked.ok && !picked.canceled && picked.path) {
              const preview = inspectSharedKbVault(picked.path, {
                expectedProjectId: '',
                devFolderRoot: roots.devFolderRoot || '',
              });
              return { ...picked, preview };
            }
            return picked;
          }

          if (action === 'vault_connect') {
            const target = String(args?.path || '').trim();
            const saved = await saveSharedKbBinding({
              dataDir: roots.dataDir,
              pluginRoot: roots.pluginRoot,
              targetPath: target,
              expectedProjectId: String(roots.sharedKbAnchor?.expectedProjectId || '').trim(),
              allowProjectSwitch: args?.allowProjectSwitch !== false,
              devFolderRoot: roots.devFolderRoot || '',
              preserveExistingRoots: {
                hubRoot: roots.hubRoot || '',
                v2Root: roots.v2Root || '',
                devFolderRoot: roots.devFolderRoot || '',
              },
            });
            if (!saved.ok) {
              return saved;
            }
            roots.kbRoot = saved.path;
            roots.kbStatus = 'connected';
            roots.kbVaultStatus = 'connected';
            roots.kbUnavailableReason = '';
            roots.kbVault = saved.vault;
            roots.sharedKbAnchor = saved.anchor;
            roots.recentSharedKbs = saved.recentSharedKbs;
            roots.kbCandidates = [];
            await store.appendOperatorAudit('kb_vault_connect', saved.vault.projectId.slice(0, 12), `records=${saved.vault.recordsCount}`);
            return saved;
          }

          if (action === 'vault_disconnect') {
            const cleared = await clearSharedKbBinding({
              dataDir: roots.dataDir,
              pluginRoot: roots.pluginRoot,
            });
            roots.kbRoot = '';
            roots.kbStatus = 'unavailable';
            roots.kbVaultStatus = 'disconnected';
            roots.kbUnavailableReason = 'KB_ROOT_NOT_CONFIGURED';
            roots.kbVault = null;
            roots.recentSharedKbs = cleared.recentSharedKbs;
            roots.kbCandidates = discoverCandidateSharedKbVaults({
              anchor: roots.sharedKbAnchor || null,
              devFolderRoot: roots.devFolderRoot || '',
              currentRoot: '',
              recent: cleared.recentSharedKbs,
            });
            await store.appendOperatorAudit('kb_vault_disconnect', 'shared_kb', 'ok=true');
            return cleared;
          }

          if (action === 'vault_rebind') {
            if (!roots.kbRoot || (roots.kbVaultStatus && roots.kbVaultStatus !== 'connected')) {
              throw new Error('KB_SHARED_UNAVAILABLE');
            }
            const res = await runSharedKbRebind(roots.kbRoot);
            await store.appendOperatorAudit('kb_vault_rebind', roots.kbVault?.projectId?.slice(0, 12) || 'shared_kb', 'ok=true');
            lastKbResult = { action, timestampUtc: new Date().toISOString(), ...res };
            return res;
          }

          if (action === 'inbox_list') {
            if (!roots.kbRoot || (roots.kbVaultStatus && roots.kbVaultStatus !== 'connected')) {
              return { ok: false, connected: false, errorCode: 'SHARED_KB_DISCONNECTED', error: 'Общая БЗ не подключена', items: [], totalMatching: 0, displayedCount: 0, nextCursor: null, completedSkippedCount: 0, invalidSkippedCount: 0 };
            }
            const cursor = args?.cursor;
            if (cursor !== undefined && cursor !== '' && (typeof cursor !== 'string' || !/^\d{1,10}$/.test(cursor))) {
              throw new Error('INVALID_INBOX_CURSOR');
            }
            const limit = args?.limit === undefined ? 50 : args.limit;
            if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('INVALID_INBOX_LIMIT');
            const page = await listSharedKbInboxPage(roots.kbRoot, { limit, cursor: cursor || '' });
            return { ok: true, ...page };
          }

          if (action === 'inbox_triage') {
            if (!roots.kbRoot || (roots.kbVaultStatus && roots.kbVaultStatus !== 'connected')) {
              throw new Error('KB_SHARED_UNAVAILABLE');
            }
            const res = await triageSharedKbInboxItem({
              kbRoot: roots.kbRoot,
              id: args?.id,
              decision: args?.decision,
              reason: args?.reason || '',
              callerToken: String(args?._appToken || ctx?.sessionToken || ''),
              expectedToken: String(ctx?.sessionToken || ''),
              requireAuth: Boolean(ctx?.sessionToken),
            });
            const remainingPage = await listSharedKbInboxPage(roots.kbRoot, { limit: 100 });
            if (roots.kbVault) {
              roots.kbVault.inboxPendingCount = remainingPage.totalMatching;
            }
            await store.appendOperatorAudit('kb_inbox_triage', String(res.id).slice(0, 40), `status=${res.status}`);
            lastKbResult = { action, timestampUtc: new Date().toISOString(), ...res };
            return { ...res, inboxPendingCount: remainingPage.totalMatching };
          }

          if (action === 'promote') {
            const recordId = String(args?.recordId || '').trim();
            if (!recordId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(recordId)) {
              throw new Error('INVALID_PROMOTE_RECORD_ID');
            }
            if (!roots.kbRoot || (roots.kbVaultStatus && roots.kbVaultStatus !== 'connected')) {
              throw new Error('KB_SHARED_UNAVAILABLE');
            }
            const cliArgs = ['kb', 'promote', '-RecordId', recordId, '-SharedRoot', roots.kbRoot, '-Json'];
            if (args?.dryRun !== false) cliArgs.push('-DryRun');
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 20000 });
            lastKbResult = { action, recordId, dryRun: args?.dryRun !== false, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit('kb_promote', recordId.slice(0, 40), `dryRun=${args?.dryRun !== false};ok=${res.ok}`);
            return lastKbResult;
          }

          if (action === 'recall') {
            const q = String(args?.query || '').trim();
            if (!q) throw new Error('KB_QUERY_REQUIRED');
            if (args?.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 30)) throw new Error('INVALID_KB_RECALL_LIMIT');
            if (args?.tokenBudget !== undefined && (!Number.isInteger(args.tokenBudget) || args.tokenBudget < 128 || args.tokenBudget > 32768)) throw new Error('INVALID_KB_TOKEN_BUDGET');
            const cliArgs = ['kb', 'recall', '-Query', q, '-Limit', String(args?.limit || 10), '-Json'];
            if (args?.tokenBudget !== undefined) cliArgs.push('-TokenBudget', String(args.tokenBudget));
            if (args?.includeDrafts) cliArgs.push('-IncludeDrafts');
            if (args?.includeShared) {
              if (!roots.kbRoot || (roots.kbVaultStatus && roots.kbVaultStatus !== 'connected')) {
                throw new Error('KB_SHARED_UNAVAILABLE');
              }
              cliArgs.push('-IncludeShared', '-SharedRoot', roots.kbRoot);
            }
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 15000 });
            const wt = roots.v2Root ? inspectGitWorktreeState(roots.v2Root, { checkRelPaths: ['knowledge/catalog.json', '.index/kb.sqlite'] }) : null;
            lastKbResult = {
              action,
              query: q,
              timestampUtc: new Date().toISOString(),
              ...(wt?.isLinkedWorktree && wt.mismatch ? { worktree: wt } : {}),
              ...res,
            };
            await store.appendOperatorAudit('kb_recall', q.slice(0, 40), `ok=${res.ok}`);
            return lastKbResult;
          }

          if (action === 'reflect') {
            const res = await runDfCli(roots, ['kb', 'reflect', '-Json'], { timeoutMs: 15000 });
            lastKbResult = { action, timestampUtc: new Date().toISOString(), ...res };
            return lastKbResult;
          }

          if (action === 'local_read') {
            const recordId = String(args?.recordId || '').trim();
            return readLocalKbRecord(roots.v2Root, recordId);
          }

          if (action === 'contradiction_check') {
            if (!roots.v2Root) throw new Error('LOCAL_KB_UNAVAILABLE');
            const catalog = await readJsonSafe(path.join(roots.v2Root, 'knowledge', 'catalog.json'), null);
            const records = Array.isArray(catalog?.records) ? catalog.records : [];
            const contentById = await loadLocalKbBodies(roots.v2Root, records);
            const recordId = String(args?.recordId || '').trim();
            if (recordId) {
              if (!LOCAL_RECORD_ID_RE.test(recordId)) throw new Error('INVALID_LOCAL_RECORD_ID');
              const target = records.find((r) => r?.id === recordId);
              if (!target) throw new Error('LOCAL_KB_RECORD_NOT_FOUND');
              const allFindings = detectKbContradictions(records, target, { maxFindings: 100, contentById });
              const findings = allFindings.slice(0, 10);
              return {
                ok: true,
                action,
                recordId,
                count: findings.length,
                total: allFindings.length,
                truncated: allFindings.length > findings.length,
                findings,
              };
            }
            const scan = scanCatalogContradictions(records, { contentById });
            return {
              ok: true,
              action,
              recordId: null,
              count: scan.count,
              total: scan.total,
              truncated: scan.truncated,
              findings: scan.pairs,
            };
          }

          if (action === 'graph') {
            const entityId = String(args?.entityId || '').trim();
            if (!entityId) throw new Error('KB_ENTITY_ID_REQUIRED');
            if (!SAFE_ENTITY_ID_RE.test(entityId)) throw new Error('INVALID_ENTITY_ID');
            const maxDepth = args?.maxDepth === undefined ? 2 : args.maxDepth;
            if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 3) throw new Error('INVALID_MAX_DEPTH');
            const res = await runDfCli(roots, ['kb', 'graph', '-EntityId', entityId, '-MaxDepth', String(maxDepth), '-Json'], { timeoutMs: 15000 });
            lastKbResult = { action, entityId, maxDepth, timestampUtc: new Date().toISOString(), ...res };
            return lastKbResult;
          }

          if (action === 'radar') {
            const res = await runDfCli(roots, ['kb', 'radar', '-Json'], { timeoutMs: 20000 });
            lastKbResult = { action, timestampUtc: new Date().toISOString(), ...res };
            return lastKbResult;
          }

          if (action === 'brief') {
            const q = String(args?.query || '').trim();
            const entityId = String(args?.entityId || '').trim();
            if (!q && !entityId) throw new Error('KB_BRIEF_QUERY_OR_ENTITY_REQUIRED');
            if (entityId && !SAFE_ENTITY_ID_RE.test(entityId)) throw new Error('INVALID_ENTITY_ID');
            const limit = args?.limit === undefined ? 6 : args.limit;
            if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('INVALID_KB_BRIEF_LIMIT');
            const cliArgs = ['kb', 'brief', '-Limit', String(limit), '-Json'];
            if (q) cliArgs.push('-Query', q);
            if (entityId) cliArgs.push('-EntityId', entityId);
            if (args?.includeShared) {
              if (!roots.kbRoot || (roots.kbVaultStatus && roots.kbVaultStatus !== 'connected')) {
                throw new Error('KB_SHARED_UNAVAILABLE');
              }
              cliArgs.push('-IncludeShared', '-SharedRoot', roots.kbRoot);
            }
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 20000 });
            lastKbResult = { action, query: q, entityId, timestampUtc: new Date().toISOString(), ...res };
            return lastKbResult;
          }

          if (action === 'rebuild_index') {
            const res = await runDfCli(roots, ['kb', 'index', '-Json'], { timeoutMs: 20000 });
            lastKbResult = { action, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit('kb_rebuild_index', 'v2_kb2', `ok=${res.ok}`);
            return lastKbResult;
          }

          if (action === 'hybrid_recall') {
            const q = String(args?.query || '').trim();
            const limit = Math.max(1, Math.min(50, Math.trunc(Number(args?.limit || 10))));
            const records = [];
            if (roots.v2Root) {
              const localCat = await readJsonSafe(path.join(roots.v2Root, 'knowledge', 'catalog.json'), null);
              for (const r of Array.isArray(localCat?.records) ? localCat.records : []) {
                if (r?.id) records.push({ ...r, source: 'local-kb', workspaceMatch: true });
              }
            }
            if (args?.includeShared && roots.kbRoot && (!roots.kbVaultStatus || roots.kbVaultStatus === 'connected')) {
              const sharedCat = await readJsonSafe(path.join(roots.kbRoot, 'knowledge', 'catalog.json'), null);
              for (const r of Array.isArray(sharedCat?.records) ? sharedCat.records : []) {
                if (r?.id) records.push({ ...r, source: 'shared-kb', workspaceMatch: false });
              }
            }
            const ranked = hybridRankCatalogRecords(records, q, {
              limit: Math.max(limit * 2, 20),
              nowMs: Date.now(),
              scope: 'global',
            });
            const balanced = quotaRoundRobinByBlockType(ranked.items, { limit });
            if (args?.format === 'oneline') {
              const scan = formatOnelineScan(ranked.items, {
                cursor: Number(args?.cursor || 0),
                limit,
              });
              return { ok: true, action, query: q, clauses: ranked.clauses, floor: ranked.floor, ...scan };
            }
            return {
              ok: true,
              action,
              query: q,
              clauses: ranked.clauses,
              floor: ranked.floor,
              topCosine: ranked.topCosine,
              count: balanced.length,
              items: balanced,
            };
          }

          if (action === 'sleep_consolidate') {
            const mode = String(args?.mode || 'preview');
            const stateBase = roots.dataDir || roots.v2Root || '';
            if (!stateBase) throw new Error('LOCAL_KB_UNAVAILABLE');
            const stateFile = path.join(stateBase, '.kb-sleep-revisions.json');
            const state = await readJsonSafe(stateFile, { auditedTopics: [], runs: [], revisions: [] });
            const localCat = roots.v2Root
              ? await readJsonSafe(path.join(roots.v2Root, 'knowledge', 'catalog.json'), null)
              : null;
            const records = Array.isArray(localCat?.records) ? localCat.records : [];

            if (mode === 'runs') {
              return { ok: true, action, mode, auditedTopics: state.auditedTopics || [], runs: state.runs || [] };
            }
            if (mode === 'undo') {
              const targetRunId = String(args?.runId || state.runs?.[state.runs.length - 1]?.runId || '').trim();
              if (!targetRunId) throw new Error('SLEEP_RUN_ID_REQUIRED');
              const undone = undoSleepConsolidation(records, state.revisions || [], targetRunId);
              const nextState = {
                auditedTopics: state.auditedTopics || [],
                runs: (state.runs || []).filter((r) => r.runId !== targetRunId),
                revisions: undone.remainingRevisions,
              };
              await writeJsonAtomic(stateFile, nextState);
              return { ok: true, action, mode, runId: targetRunId, restoredCount: undone.restoredCount };
            }
            const runId = String(args?.runId || `sleep-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '-');
            const shouldTrigger = args?.changedSinceTidy === undefined
              ? true
              : shouldTriggerSleepConsolidation({ changedSinceTidy: args.changedSinceTidy });
            const plan = planSleepConsolidation({
              records,
              auditedTopics: state.auditedTopics || [],
              maxTopicsPerRun: args?.maxTopicsPerRun || 10,
              runId,
            });
            const batches = packIndependentBatches(plan.operations.map((op) => ({
              topicKey: op.topic,
              targetIds: [op.keepId, op.targetId],
              op,
            })));
            if (mode === 'preview') {
              return { ok: true, action, mode, shouldTrigger, plan, batches };
            }
            const applied = applySleepConsolidation(records, plan, { nowIso: new Date().toISOString() });
            const nextState = {
              auditedTopics: plan.nextAuditedTopics,
              runs: [...(state.runs || []).slice(-19), {
                runId: plan.runId,
                appliedAtIso: new Date().toISOString(),
                operationsCount: plan.operations.length,
                revisionsCount: applied.revisions.length,
              }],
              revisions: [...(state.revisions || []), ...applied.revisions].slice(-500),
            };
            await writeJsonAtomic(stateFile, nextState);
            const decisionSample = plan.operations.find((o) => o.mergedDecision)
              ? combineDecisionSafe(null, plan.operations.find((o) => o.mergedDecision).mergedDecision)
              : null;
            return {
              ok: true,
              action,
              mode,
              runId: plan.runId,
              operationsCount: plan.operations.length,
              revisionsRecorded: applied.revisions.length,
              batchesCount: batches.length,
              decisionSample,
            };
          }

          if (action === 'verify_receipt') {
            if (args?.receipt && Array.isArray(args?.turns)) {
              const verification = verifyPointerReceipt(args.receipt, args.turns);
              return { ok: verification.ok, action, ...verification };
            }
            const turns = Array.isArray(args?.turns) ? args.turns : [];
            const startTurn = Math.max(0, Math.trunc(Number(args?.startTurn || 0)));
            const endTurn = Math.max(startTurn, Math.trunc(Number(args?.endTurn ?? startTurn)));
            const first = turns[startTurn] || {};
            const last = turns[endTurn] || first;
            const receipt = createPointerReceipt({
              sourceId: args?.sourceId || 'kb-session',
              startTurn,
              endTurn,
              startRole: first.role || 'user',
              startText: first.text || '',
              endRole: last.role || 'assistant',
              endText: last.text || '',
              createdAtIso: new Date().toISOString(),
            });
            return { ok: true, action, receipt };
          }

          if (action === 'compact_rescue') {
            const clauses = Array.isArray(args?.clauses) ? args.clauses : [];
            const compactedText = String(args?.compactedText || '');
            const rescue = rescueCompactCoverage(clauses, compactedText);
            return { ok: true, action, ...rescue };
          }

          throw new Error(`UNSUPPORTED_KB_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const { roots } = ctx;
      const envKbRoot = String(process.env.DF_CONTROL_KB_ROOT || '').trim();
      if (!envKbRoot && (roots.dataDir || roots.pluginRoot)) {
        const latest = readWorkspaceRootsSync({ dataDir: roots.dataDir, pluginRoot: roots.pluginRoot }).data;
        if (latest && typeof latest === 'object') {
          if (Object.hasOwn(latest, 'kbRoot')) {
            roots.kbRoot = String(latest.kbRoot || '').trim();
          }
          if (!String(process.env.DF_CONTROL_V2_ROOT || '').trim() && typeof latest.v2Root === 'string' && latest.v2Root.trim()) {
            roots.v2Root = path.resolve(latest.v2Root.trim());
          }
          if (!String(process.env.DF_CONTROL_DEV_ROOT || '').trim() && typeof latest.devFolderRoot === 'string' && latest.devFolderRoot.trim()) {
            roots.devFolderRoot = path.resolve(latest.devFolderRoot.trim());
          }
          if (Object.hasOwn(latest, 'sharedKbAnchor')) {
            roots.sharedKbAnchor = latest.sharedKbAnchor && typeof latest.sharedKbAnchor === 'object' ? latest.sharedKbAnchor : null;
          }
          if (Array.isArray(latest.recentSharedKbs)) {
            roots.recentSharedKbs = latest.recentSharedKbs;
          }
        }
      }

      const localCatalog = roots.v2Root
        ? await readJsonSafe(path.join(roots.v2Root, 'knowledge', 'catalog.json'), null)
        : null;
      const localKbSummary = summarizeLocalKbCatalog(localCatalog);
      const localWorktree = roots.v2Root
        ? inspectGitWorktreeState(roots.v2Root, { checkRelPaths: ['knowledge/catalog.json', '.index/kb.sqlite'] })
        : { checked: false, inGitRepo: false, isLinkedWorktree: false, mismatch: false, warning: '' };
      localKbSummary.worktree = localWorktree;
      const acceptedCount = localKbSummary.acceptedCount;

      let vault = null;
      let vaultStatus = 'disconnected';
      if (roots.kbRoot) {
        const expectedProjectId = envKbRoot ? '' : String(roots.sharedKbAnchor?.expectedProjectId || '').trim();
        const inspected = inspectSharedKbVault(roots.kbRoot, {
          expectedProjectId,
          devFolderRoot: roots.devFolderRoot || '',
        });
        if (inspected.ok && inspected.vault) {
          vault = inspected.vault;
          vaultStatus = 'connected';
          roots.kbRoot = inspected.path;
          roots.kbVault = inspected.vault;
          roots.kbVaultStatus = 'connected';
          roots.kbStatus = 'connected';
          roots.kbUnavailableReason = '';
          roots.kbCandidates = [];
        } else {
          vault = inspected.vault || null;
          vaultStatus = inspected.status || 'invalid';
          roots.kbVault = vault;
          roots.kbVaultStatus = vaultStatus;
          roots.kbStatus = 'unavailable';
          roots.kbUnavailableReason = inspected.reason || '';
          roots.kbCandidates = discoverCandidateSharedKbVaults({
            anchor: roots.sharedKbAnchor || null,
            devFolderRoot: roots.devFolderRoot || '',
            currentRoot: roots.kbRoot || '',
            recent: Array.isArray(roots.recentSharedKbs) ? roots.recentSharedKbs : [],
          });
        }
      } else {
        roots.kbVault = null;
        roots.kbVaultStatus = 'disconnected';
        roots.kbStatus = 'unavailable';
        roots.kbUnavailableReason = 'KB_ROOT_NOT_CONFIGURED';
        roots.kbCandidates = discoverCandidateSharedKbVaults({
          anchor: roots.sharedKbAnchor || null,
          devFolderRoot: roots.devFolderRoot || '',
          currentRoot: '',
          recent: Array.isArray(roots.recentSharedKbs) ? roots.recentSharedKbs : [],
        });
      }
      const inboxPage = vaultStatus === 'connected' && roots.kbRoot
        ? await listSharedKbInboxPage(roots.kbRoot, { limit: 50 })
        : { items: [], totalMatching: 0, displayedCount: 0, nextCursor: null, completedSkippedCount: 0, invalidSkippedCount: 0 };
      const sharedRecordsCount = vault?.recordsCount ?? (roots.kbRoot
        ? await countFilesInDir(path.join(roots.kbRoot, 'knowledge', 'records'), '.md')
        : 0);
      const sharedInboxCount = vaultStatus === 'connected' && roots.kbRoot
        ? inboxPage.totalMatching
        : (vault?.inboxPendingCount ?? 0);

      return {
        descriptor: {
          id: 'knowledge-base',
          group: 'engineering',
          title: 'База Знаний (KB + KB2)',
          shortTitle: 'База Знаний',
          icon: '◈',
          order: 80,
          status: 'active',
          badge: vaultStatus === 'connected' ? `${acceptedCount + sharedRecordsCount} зап.` : '⚠ БЗ',
        },
        alerts: [
          ...(vaultStatus === 'connected'
            ? []
            : [{
              severity: 'warn',
              code: roots.kbUnavailableReason || 'SHARED_KB_DISCONNECTED',
              title: 'Общая База знаний не подключена',
              message: 'Укажите папку переносного vault (.kb-vault.json), чтобы включить федеративный поиск и inbox.',
            }]),
          ...(localWorktree.mismatch
            ? [{
              severity: 'warn',
              code: 'KB_WORKTREE_MISMATCH',
              title: 'KB2: рассинхрон linked worktree',
              message: localWorktree.warning,
            }]
            : []),
        ],
        data: {
          localKb: localKbSummary,
          sharedKb: {
            configured: Boolean(roots.kbRoot),
            status: roots.kbStatus || (roots.kbRoot ? 'connected' : 'unavailable'),
            vaultStatus,
            unavailableReason: roots.kbUnavailableReason || '',
            path: roots.kbRoot || '',
            vault,
            anchor: roots.sharedKbAnchor || null,
            recent: Array.isArray(roots.recentSharedKbs)
              ? roots.recentSharedKbs.map((entry) => {
                if (
                  vaultStatus === 'connected'
                  && roots.kbRoot
                  && entry?.path
                  && path.resolve(String(entry.path)).toLowerCase() === path.resolve(roots.kbRoot).toLowerCase()
                ) {
                  return { ...entry, recordsCount: sharedRecordsCount };
                }
                return entry;
              })
              : [],
            candidates: Array.isArray(roots.kbCandidates) ? roots.kbCandidates : [],
            envOverrideActive: Boolean(process.env.DF_CONTROL_KB_ROOT),
            recordsCount: sharedRecordsCount,
            inboxPendingCount: sharedInboxCount,
            inboxDisplayedCount: inboxPage.displayedCount,
            inboxTotalMatching: inboxPage.totalMatching,
            inboxOffset: 0,
            inboxNextCursor: inboxPage.nextCursor,
            inboxItems: inboxPage.items,
          },
          lastKbResult,
          waveCMemory: buildWaveCMemoryDiagnostics({
            search: {
              rows: (inboxPage?.items || []).slice(0, 50).map((it) => ({
                id: String(it.draftId || it.id || ''),
                kind: 'inbox_draft',
                title: String(it.title || it.draftId || ''),
                createdAtMs: Date.parse(it.createdAt || '') || 0,
              })),
              limit: 20,
              stage: 'index',
            },
            results: (inboxPage?.items || []).slice(0, 20).map((it) => ({
              id: String(it.draftId || it.id || ''),
              body: String(it.title || it.summary || ''),
            })),
          }),
        },
      };
    },
  };
}

export function buildWaveCMemoryDiagnostics(input = {}) {
  const notEvaluated = (reason) => ({ status: 'NOT_EVALUATED', evaluated: false, reason });
  const hasSearch = Boolean(input.search && Array.isArray(input.search.rows) && input.search.rows.length > 0);
  const hasResults = Array.isArray(input.results) && input.results.length > 0;
  const hasRepair = Boolean(input.repair && typeof input.repair === 'object' && Object.keys(input.repair).length > 0);
  const hasPagination = Boolean(input.paginationEvent && typeof input.paginationEvent === 'object' && Object.keys(input.paginationEvent).length > 0);
  return {
    progressiveSearch: hasSearch ? runProgressiveMemorySearch(input.search) : notEvaluated('NO_SEARCH_ROWS'),
    compactProjection: hasResults
      ? buildCompactSearchProjection(input.results, input.relationsMap || {}, input.projectionOptions || {})
      : notEvaluated('NO_RESULTS_TO_PROJECT'),
    ownerRepair: hasRepair ? planAndApplyOwnerRepair(input.repair) : notEvaluated('NO_REPAIR_PLAN_SUPPLIED'),
    observationValidation: input.event !== undefined
      ? validateStrictObservationEvent(input.event, input.eventOptions || {})
      : null,
    paginationState: hasPagination
      ? reduceHybridSearchPaginationState(input.paginationState || {}, input.paginationEvent)
      : notEvaluated('NO_PAGINATION_EVENT'),
  };
}
