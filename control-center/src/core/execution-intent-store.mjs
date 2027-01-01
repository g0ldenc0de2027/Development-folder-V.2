import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  evaluateIdempotentIntent,
  resampleExecutionAdmission,
  transitionExecutionIntent,
  validateStartExecutionRequest,
} from './execution-intent.mjs';
import { withImmediateTransaction } from './sqlite-wal-valve.mjs';

const O_NOFOLLOW_FLAG = Number.isInteger(fs.constants?.O_NOFOLLOW) ? fs.constants.O_NOFOLLOW : 0;

function assertNoSymlinkAncestry(targetPath) {
  let cur = path.resolve(targetPath);
  let reachedRoot = false;
  for (let i = 0; i < 128; i += 1) {
    try {
      const lst = fs.lstatSync(cur);
      if (lst.isSymbolicLink()) {
        const err = new Error(`SYMLINK_ANCESTRY_BLOCKED: ${cur}`);
        err.code = 'SYMLINK_EVIDENCE_BLOCKED';
        throw err;
      }
    } catch (err) {
      if (err?.code === 'SYMLINK_EVIDENCE_BLOCKED') throw err;
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      reachedRoot = true;
      break;
    }
    cur = parent;
  }
  if (!reachedRoot) {
    const err = new Error(`PATH_DEPTH_LIMIT_EXCEEDED: ${targetPath}`);
    err.code = 'SYMLINK_EVIDENCE_BLOCKED';
    throw err;
  }
}

function assertSafeEvidenceFile(filePath, { allowMissing = true } = {}) {
  assertNoSymlinkAncestry(filePath);
  let lst;
  try {
    lst = fs.lstatSync(filePath);
  } catch (err) {
    if (allowMissing && err?.code === 'ENOENT') return null;
    throw err;
  }
  if (lst.isSymbolicLink()) {
    const err = new Error(`SYMLINK_EVIDENCE_BLOCKED: ${filePath}`);
    err.code = 'SYMLINK_EVIDENCE_BLOCKED';
    throw err;
  }
  if (!lst.isFile()) {
    const err = new Error(`NON_REGULAR_EVIDENCE_FILE: ${filePath}`);
    err.code = 'NON_REGULAR_EVIDENCE_FILE';
    throw err;
  }
  if (Number(lst.nlink) > 1) {
    const err = new Error(`HARDLINK_EVIDENCE_BLOCKED: ${filePath}`);
    err.code = 'HARDLINK_EVIDENCE_BLOCKED';
    throw err;
  }
  return lst;
}

function writeFullSync(fd, buf) {
  let offset = 0;
  while (offset < buf.byteLength) {
    const n = fs.writeSync(fd, buf, offset, buf.byteLength - offset);
    if (n <= 0) {
      throw new Error('EVIDENCE_SHORT_WRITE');
    }
    offset += n;
  }
}

function writeAndFsyncFileAtomic(targetPath, content) {
  assertSafeEvidenceFile(targetPath, { allowMissing: true });
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW_FLAG, 0o600);
  try {
    writeFullSync(fd, Buffer.from(content, 'utf8'));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  assertSafeEvidenceFile(targetPath, { allowMissing: true });
  fs.renameSync(tmpPath, targetPath);
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function computeEvidenceHashChain(lines) {
  let prev = 'GENESIS';
  for (const line of lines) {
    prev = sha256Hex(`${prev}\n${line}`);
  }
  return prev;
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * B4: Exclusive lock file with stale-lock recovery (dead PID or age >= staleMs).
 */
function withEvidenceLock(lockPath, fn, { staleMs = 30_000, nowFn = Date.now } = {}) {
  assertNoSymlinkAncestry(lockPath);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const clock = typeof nowFn === 'function' ? nowFn : Date.now;
  const nowMs = clock();
  const ownerToken = `${process.pid}:${nowMs}:${crypto.randomBytes(8).toString('hex')}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd;
    try {
      fd = fs.openSync(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW_FLAG, 0o600);
    } catch (err) {
      if (err?.code === 'EEXIST') {
        if (attempt === 0) {
          try {
            const st = fs.lstatSync(lockPath);
            const raw = fs.readFileSync(lockPath, 'utf8').trim();
            const [pidStr, tsStr] = raw.split(':');
            const ownerPid = Number(pidStr);
            const tsMs = Number(tsStr);
            const isMalformedOrEmpty = !raw || !Number.isInteger(ownerPid) || ownerPid <= 0;
            const deadPid = Number.isInteger(ownerPid) && ownerPid > 0 && !isPidAlive(ownerPid);
            const oldMalformed = isMalformedOrEmpty && (nowMs - st.mtimeMs >= staleMs);
            // B1: NEVER steal a lock held by a live PID; only recover dead PIDs or stale empty/malformed locks
            if (deadPid || oldMalformed) {
              const tombstone = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
              fs.renameSync(lockPath, tombstone);
              try {
                const tRaw = fs.readFileSync(tombstone, 'utf8').trim();
                const [tPidStr] = tRaw.split(':');
                const tPid = Number(tPidStr);
                const tMalformed = !tRaw || !Number.isInteger(tPid) || tPid <= 0;
                const tDead = Number.isInteger(tPid) && tPid > 0 && !isPidAlive(tPid);
                if (!tDead && !tMalformed) {
                  // A live writer raced between lstat/read and rename; restore it if slot is empty.
                  if (!fs.existsSync(lockPath)) {
                    fs.renameSync(tombstone, lockPath);
                  }
                } else {
                  fs.unlinkSync(tombstone);
                  continue;
                }
              } catch {
                try { fs.unlinkSync(tombstone); } catch { /* ignore */ }
              }
            }
          } catch { /* fall through to contended error */ }
        }
        const busy = new Error(`EVIDENCE_LOCK_CONTENDED: ${lockPath}`);
        busy.code = 'EVIDENCE_LOCK_CONTENDED';
        throw busy;
      }
      throw err;
    }
    try {
      writeFullSync(fd, Buffer.from(`${ownerToken}\n`, 'utf8'));
      return fn();
    } finally {
      fs.closeSync(fd);
      // B1: Release lock ONLY if we still own the exact token
      try {
        if (fs.readFileSync(lockPath, 'utf8').trim() === ownerToken) {
          fs.unlinkSync(lockPath);
        }
      } catch { /* ignore */ }
    }
  }
  const busy = new Error(`EVIDENCE_LOCK_CONTENDED: ${lockPath}`);
  busy.code = 'EVIDENCE_LOCK_CONTENDED';
  throw busy;
}

function verifyEvidencePair(evidenceLogPath, manifestPath, dbEntries = null) {
  try {
    assertSafeEvidenceFile(evidenceLogPath, { allowMissing: true });
    assertSafeEvidenceFile(manifestPath, { allowMissing: true });
  } catch (err) {
    return { ok: false, code: err?.code || 'EVIDENCE_FILE_UNSAFE', reason: err?.message || '' };
  }
  const dbCount = Array.isArray(dbEntries) ? dbEntries.length : 0;
  const logExists = fs.existsSync(evidenceLogPath);
  const manExists = fs.existsSync(manifestPath);
  if (!logExists && !manExists) {
    if (dbCount > 0) {
      return { ok: false, code: 'EVIDENCE_LOG_MISSING_FOR_DB_ROWS', dbCount };
    }
    return { ok: true, code: 'EMPTY_CLEAN', lineCount: 0, byteLength: 0, headSha256: 'GENESIS' };
  }
  if (logExists !== manExists) {
    return { ok: false, code: 'EVIDENCE_MANIFEST_MISMATCH', reason: 'Log or manifest missing.' };
  }
  let manifest;
  let rawBytes;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    rawBytes = fs.readFileSync(evidenceLogPath);
  } catch (err) {
    return { ok: false, code: 'EVIDENCE_MANIFEST_CORRUPT', reason: err?.message || '' };
  }
  if (!manifest || typeof manifest !== 'object'
    || !Number.isInteger(manifest.lineCount) || manifest.lineCount < 0
    || !Number.isInteger(manifest.byteLength) || manifest.byteLength < 0
    || typeof manifest.headSha256 !== 'string') {
    return { ok: false, code: 'EVIDENCE_MANIFEST_CORRUPT' };
  }
  const rawText = rawBytes.toString('utf8');
  if (rawText.length > 0 && !rawText.endsWith('\n')) {
    return { ok: false, code: 'EVIDENCE_LOG_TRUNCATED_LINE' };
  }
  const lines = rawText.split('\n').filter(Boolean);
  if (rawBytes.byteLength !== manifest.byteLength || lines.length !== manifest.lineCount) {
    return { ok: false, code: 'EVIDENCE_LOG_LENGTH_MISMATCH', expectedLines: manifest.lineCount, actualLines: lines.length };
  }
  const computed = computeEvidenceHashChain(lines);
  if (computed !== manifest.headSha256) {
    return { ok: false, code: 'EVIDENCE_LOG_HASH_MISMATCH', expectedHash: manifest.headSha256, actualHash: computed };
  }
  // B2: Row-by-row authoritative payload verification against SQLite
  if (Array.isArray(dbEntries)) {
    if (lines.length !== dbEntries.length) {
      return { ok: false, code: 'EVIDENCE_DB_COUNT_MISMATCH', dbCount: dbEntries.length, actualLines: lines.length };
    }
    for (let i = 0; i < dbEntries.length; i += 1) {
      let parsed;
      try {
        parsed = JSON.parse(lines[i]);
      } catch {
        return { ok: false, code: 'EVIDENCE_LOG_CORRUPT_JSON', lineIndex: i };
      }
      const dbRow = dbEntries[i];
      if (typeof dbRow.payload_json === 'string') {
        const recomputedSha = sha256Hex(dbRow.payload_json);
        if (recomputedSha !== dbRow.entry_sha256) {
          return { ok: false, code: 'EVIDENCE_DB_PAYLOAD_TAMPERED', lineIndex: i };
        }
        let dbPayload;
        try { dbPayload = JSON.parse(dbRow.payload_json); } catch {
          return { ok: false, code: 'EVIDENCE_DB_PAYLOAD_CORRUPT', lineIndex: i };
        }
        const expectedCanonical = JSON.stringify({ ...dbPayload, entrySha256: recomputedSha });
        if (lines[i] !== expectedCanonical) {
          return { ok: false, code: 'EVIDENCE_DB_ENTRY_MISMATCH', lineIndex: i };
        }
      } else if (parsed?.entrySha256 !== dbRow.entry_sha256 || parsed?.idempotencyKey !== dbRow.idempotency_key) {
        return { ok: false, code: 'EVIDENCE_DB_ENTRY_MISMATCH', lineIndex: i };
      }
    }
  }
  return { ok: true, code: 'OK', lineCount: lines.length, byteLength: rawBytes.byteLength, headSha256: computed };
}

/**
 * Pure read-only verification helper for health checks without creating/mutating SQLite files.
 */
export function verifyExecutionIntentArtifactsReadOnly({ dbPath, evidenceLogPath, manifestPath }) {
  try {
    assertNoSymlinkAncestry(dbPath);
    assertSafeEvidenceFile(evidenceLogPath, { allowMissing: true });
    assertSafeEvidenceFile(manifestPath, { allowMissing: true });
  } catch (err) {
    return { ok: false, code: err?.code || 'EVIDENCE_FILE_UNSAFE', reason: err?.message || '' };
  }
  const dbExists = fs.existsSync(dbPath);
  const logExists = fs.existsSync(evidenceLogPath);
  const manExists = fs.existsSync(manifestPath);
  if (!dbExists && !logExists && !manExists) {
    return { ok: false, initialized: false, code: 'NOT_INITIALIZED', lineCount: 0 };
  }
  if (!dbExists && (logExists || manExists)) {
    return { ok: false, code: 'ORPHANED_EVIDENCE_WITHOUT_DB' };
  }
  let roDb = null;
  try {
    roDb = new DatabaseSync(dbPath, { readOnly: true });
    const tbl = roDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_evidence_entries'").get();
    const dbEntries = tbl
      ? roDb.prepare('SELECT ordinal, idempotency_key, payload_json, entry_sha256 FROM execution_evidence_entries ORDER BY ordinal ASC').all()
      : [];
    return verifyEvidencePair(evidenceLogPath, manifestPath, dbEntries);
  } catch (err) {
    return { ok: false, code: 'EVIDENCE_DB_READ_FAILED', reason: err?.message || '' };
  } finally {
    try { roDb?.close(); } catch { /* ignore */ }
  }
}

export function openExecutionIntentStore({ dbPath, evidenceLogPath, manifestPath, lockStaleMs = 30_000, nowFn = Date.now }) {
  if (!dbPath || !evidenceLogPath || !manifestPath) {
    throw new Error('EXECUTION_INTENT_PATHS_REQUIRED');
  }
  assertNoSymlinkAncestry(dbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS execution_intents (
      ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL,
      session_name TEXT NOT NULL,
      request_digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','reconciling','admitted','needs_attention')),
      reason_code TEXT NOT NULL,
      approval_id TEXT NOT NULL,
      candidate_digest TEXT NOT NULL,
      image_digest TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS execution_evidence_entries (
      ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      entry_sha256 TEXT NOT NULL,
      created_at_utc TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_exec_evidence_no_update
    BEFORE UPDATE ON execution_evidence_entries
    BEGIN
      SELECT RAISE(ABORT, 'EVIDENCE_IMMUTABLE');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_exec_evidence_no_delete
    BEFORE DELETE ON execution_evidence_entries
    BEGIN
      SELECT RAISE(ABORT, 'EVIDENCE_IMMUTABLE');
    END;
    CREATE TABLE IF NOT EXISTS execution_evidence_meta (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      published_ordinal INTEGER NOT NULL DEFAULT 0,
      publishing_ordinal INTEGER NOT NULL DEFAULT 0,
      updated_at_utc TEXT NOT NULL DEFAULT ''
    );
  `);
  // Legacy migration (Codex P1): if meta row does not exist yet and evidence rows already exist,
  // treat those rows as previously published so deleted log/manifest files fail closed.
  const existingMeta = db.prepare('SELECT id FROM execution_evidence_meta WHERE id = 1').get();
  if (!existingMeta) {
    const legacyRowCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM execution_evidence_entries').get()?.cnt) || 0;
    db.prepare('INSERT INTO execution_evidence_meta (id, published_ordinal, publishing_ordinal, updated_at_utc) VALUES (1, ?, ?, ?)')
      .run(legacyRowCount, legacyRowCount, '');
  }

  const lockPath = `${evidenceLogPath}.lock`;

  function listDbEvidence() {
    return db.prepare('SELECT ordinal, idempotency_key, payload_json, entry_sha256, created_at_utc FROM execution_evidence_entries ORDER BY ordinal ASC').all();
  }

  function verifyEvidenceLogIntegrity() {
    return verifyEvidencePair(evidenceLogPath, manifestPath, listDbEvidence());
  }

  /**
   * B3: Crash-consistent publisher projecting authoritative SQLite rows into JSONL + manifest.
   * Refuses to silently overwrite tampered existing prefixes.
   */
  function syncEvidenceLogFromDb() {
    return withEvidenceLock(lockPath, () => {
      assertSafeEvidenceFile(evidenceLogPath, { allowMissing: true });
      assertSafeEvidenceFile(manifestPath, { allowMissing: true });
      const dbEntries = listDbEvidence();
      const expectedLines = dbEntries.map((row) => {
        const computed = sha256Hex(row.payload_json);
        if (computed !== row.entry_sha256) {
          const err = new Error('EVIDENCE_DB_PAYLOAD_TAMPERED');
          err.code = 'EVIDENCE_DB_PAYLOAD_TAMPERED';
          throw err;
        }
        return JSON.stringify({ ...JSON.parse(row.payload_json), entrySha256: computed });
      });

      const meta = db.prepare('SELECT published_ordinal, publishing_ordinal FROM execution_evidence_meta WHERE id = 1').get()
        || { published_ordinal: 0, publishing_ordinal: 0 };
      const publishedOrdinal = Number(meta.published_ordinal) || 0;
      const publishingOrdinal = Number(meta.publishing_ordinal) || 0;

      const logExists = fs.existsSync(evidenceLogPath);
      const manExists = fs.existsSync(manifestPath);
      const existingRaw = logExists ? fs.readFileSync(evidenceLogPath) : Buffer.alloc(0);
      const existingText = existingRaw.toString('utf8');
      const existingLines = logExists
        ? existingText.split('\n').filter(Boolean)
        : [];
      if (existingLines.length > expectedLines.length) {
        const err = new Error('EVIDENCE_LOG_LENGTH_MISMATCH');
        err.code = 'EVIDENCE_LOG_LENGTH_MISMATCH';
        throw err;
      }
      for (let i = 0; i < existingLines.length; i += 1) {
        if (existingLines[i] !== expectedLines[i]) {
          const err = new Error('EVIDENCE_DB_ENTRY_MISMATCH');
          err.code = 'EVIDENCE_DB_ENTRY_MISMATCH';
          throw err;
        }
      }
      // B2 + DF-SYS02/03: Verify existing manifest matches existing log, allowing only
      // crash-window recovery tightly bounded by execution_evidence_meta [publishedOrdinal, publishingOrdinal].
      if (logExists && !manExists) {
        const validInitialCrashRecovery = publishedOrdinal === 0
          && publishingOrdinal > 0
          && existingText.endsWith('\n')
          && existingLines.length <= publishingOrdinal
          && existingLines.length <= expectedLines.length;
        if (!validInitialCrashRecovery) {
          const err = new Error('EVIDENCE_MANIFEST_MISMATCH');
          err.code = 'EVIDENCE_MANIFEST_MISMATCH';
          throw err;
        }
      } else if (!logExists && manExists) {
        const err = new Error('EVIDENCE_MANIFEST_MISMATCH');
        err.code = 'EVIDENCE_MANIFEST_MISMATCH';
        throw err;
      } else if (manExists) {
        const curMan = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const exactMatch = curMan?.lineCount === existingLines.length
          && curMan?.byteLength === existingRaw.byteLength
          && curMan?.headSha256 === computeEvidenceHashChain(existingLines);
        if (exactMatch && existingLines.length < publishedOrdinal) {
          const err = new Error('EVIDENCE_LOG_LENGTH_MISMATCH');
          err.code = 'EVIDENCE_LOG_LENGTH_MISMATCH';
          throw err;
        }
        if (!exactMatch) {
          const prefixLines = Number.isInteger(curMan?.lineCount) && curMan.lineCount >= 0 && curMan.lineCount < existingLines.length
            ? existingLines.slice(0, curMan.lineCount)
            : null;
          const prefixBuf = prefixLines !== null
            ? Buffer.from(prefixLines.length > 0 ? `${prefixLines.join('\n')}\n` : '', 'utf8')
            : null;
          const validIncrementalCrashRecovery = publishingOrdinal > publishedOrdinal
            && curMan?.lineCount === publishedOrdinal
            && prefixLines !== null
            && existingText.endsWith('\n')
            && existingLines.length <= publishingOrdinal
            && existingLines.length <= expectedLines.length
            && prefixBuf.byteLength === curMan.byteLength
            && computeEvidenceHashChain(prefixLines) === curMan.headSha256;
          if (!validIncrementalCrashRecovery) {
            const err = new Error('EVIDENCE_LOG_HASH_MISMATCH');
            err.code = 'EVIDENCE_LOG_HASH_MISMATCH';
            throw err;
          }
        }
      } else if (publishedOrdinal > 0) {
        const err = new Error('EVIDENCE_LOG_MISSING_FOR_DB_ROWS');
        err.code = 'EVIDENCE_LOG_MISSING_FOR_DB_ROWS';
        throw err;
      }

      const lastTsUtc = dbEntries.length ? String(dbEntries[dbEntries.length - 1].created_at_utc || '') : '';
      db.prepare('UPDATE execution_evidence_meta SET publishing_ordinal = ?, updated_at_utc = ? WHERE id = 1')
        .run(expectedLines.length, lastTsUtc);
      const nextContent = expectedLines.length > 0 ? `${expectedLines.join('\n')}\n` : '';
      writeAndFsyncFileAtomic(evidenceLogPath, nextContent);
      const rawBuf = Buffer.from(nextContent, 'utf8');
      const manifest = {
        schemaVersion: 1,
        lineCount: expectedLines.length,
        byteLength: rawBuf.byteLength,
        headSha256: computeEvidenceHashChain(expectedLines),
        updatedAtUtc: lastTsUtc,
      };
      writeAndFsyncFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      db.prepare('UPDATE execution_evidence_meta SET published_ordinal = ?, publishing_ordinal = ?, updated_at_utc = ? WHERE id = 1')
        .run(expectedLines.length, expectedLines.length, lastTsUtc);
      return manifest;
    }, { staleMs: lockStaleMs, nowFn });
  }

  function appendEvidenceLogSafe(entry, { dbEntriesForCheck = null } = {}) {
    return withEvidenceLock(lockPath, () => {
      assertSafeEvidenceFile(evidenceLogPath, { allowMissing: true });
      assertSafeEvidenceFile(manifestPath, { allowMissing: true });

      const priorEntries = dbEntriesForCheck !== null ? dbEntriesForCheck : listDbEvidence();
      const preCheck = verifyEvidencePair(evidenceLogPath, manifestPath, priorEntries);
      if (!preCheck.ok) {
        const err = new Error(`EVIDENCE_PRECHECK_FAILED: ${preCheck.code}`);
        err.code = preCheck.code;
        throw err;
      }

      fs.mkdirSync(path.dirname(evidenceLogPath), { recursive: true });
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });

      const serialized = JSON.stringify(entry);
      const lineBuf = Buffer.from(`${serialized}\n`, 'utf8');
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | O_NOFOLLOW_FLAG;
      const fd = fs.openSync(evidenceLogPath, flags, 0o600);
      try {
        const lst = fs.fstatSync(fd);
        if (Number(lst.nlink) > 1) {
          const err = new Error(`HARDLINK_EVIDENCE_BLOCKED: ${evidenceLogPath}`);
          err.code = 'HARDLINK_EVIDENCE_BLOCKED';
          throw err;
        }
        writeFullSync(fd, lineBuf);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      const nextHead = sha256Hex(`${preCheck.headSha256 || 'GENESIS'}\n${serialized}`);
      const manifest = {
        schemaVersion: 1,
        lineCount: (preCheck.lineCount || 0) + 1,
        byteLength: (preCheck.byteLength || 0) + lineBuf.byteLength,
        headSha256: nextHead,
        updatedAtUtc: String(entry.atUtc || ''),
      };
      writeAndFsyncFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      return manifest;
    }, { staleMs: lockStaleMs, nowFn });
  }

  function admitExecutionIntent({
    request,
    nowUtc,
    approval,
    expectedCandidateDigest,
    allowedWorkspaceRoot = '',
  } = {}) {
    const validated = validateStartExecutionRequest(request, { allowedWorkspaceRoot });
    if (!validated.ok) {
      return { ok: false, ...validated };
    }
    const norm = validated.normalized;
    const digest = validated.requestDigest;

    // B1: Require strict 3-way candidateDigest equality & explicit approvalId + taskId binding BEFORE replay or admission
    if (typeof expectedCandidateDigest !== 'string' || !expectedCandidateDigest
      || expectedCandidateDigest !== norm.candidateDigest) {
      return { ok: false, code: 'CANDIDATE_DIGEST_MISMATCH' };
    }
    if (!approval || typeof approval !== 'object'
      || typeof approval.approvalId !== 'string' || approval.approvalId !== norm.approvalId) {
      return { ok: false, code: 'APPROVAL_ID_MISMATCH' };
    }
    if (typeof approval.taskId !== 'string' || approval.taskId !== norm.taskId) {
      return { ok: false, code: 'APPROVAL_TASK_MISMATCH' };
    }
    if (typeof approval.candidateDigest !== 'string' || approval.candidateDigest !== norm.candidateDigest) {
      return { ok: false, code: 'CANDIDATE_DIGEST_MISMATCH' };
    }

    // Commit authoritatively to SQLite inside BEGIN IMMEDIATE
    const committed = withImmediateTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM execution_intents WHERE idempotency_key = ?').get(norm.idempotencyKey);
      const idemp = evaluateIdempotentIntent(
        existing ? { requestDigest: existing.request_digest, state: existing.state, ordinal: existing.ordinal, reasonCode: existing.reason_code } : null,
        digest,
      );
      if (idemp.outcome === 'REQUEST_CONFLICT') {
        return { early: true, result: { ok: false, outcome: 'REQUEST_CONFLICT', code: 'REQUEST_CONFLICT' } };
      }
      if (idemp.outcome === 'EXACT_REPLAY') {
        return {
          early: true,
          replay: true,
          result: {
            ok: existing.state === 'admitted',
            outcome: 'EXACT_REPLAY',
            code: existing.reason_code,
            state: existing.state,
            ordinal: existing.ordinal,
            requestDigest: existing.request_digest,
          },
        };
      }

      db.prepare(`
        INSERT INTO execution_intents (
          idempotency_key, task_id, session_name, request_digest, state,
          reason_code, approval_id, candidate_digest, image_digest, updated_at_utc
        ) VALUES (?, ?, ?, ?, 'pending', 'PENDING_RECONCILE', ?, ?, ?, ?)
      `).run(
        norm.idempotencyKey, norm.taskId, norm.sessionName, digest,
        norm.approvalId, norm.candidateDigest, norm.imageDigest, String(nowUtc || ''),
      );

      const t1 = transitionExecutionIntent('pending', 'reconciling');
      if (!t1.ok) throw new Error(t1.code);
      db.prepare("UPDATE execution_intents SET state = 'reconciling', updated_at_utc = ? WHERE idempotency_key = ? AND state = 'pending'")
        .run(String(nowUtc || ''), norm.idempotencyKey);

      const resampled = resampleExecutionAdmission({
        nowUtc,
        approval,
        expectedCandidateDigest,
        windowStartUtc: norm.windowStartUtc,
        windowEndUtc: norm.windowEndUtc,
        blackouts: norm.blackouts,
      });
      const finalState = resampled.ok ? 'admitted' : 'needs_attention';
      const t2 = transitionExecutionIntent('reconciling', finalState);
      if (!t2.ok) throw new Error(t2.code);
      db.prepare("UPDATE execution_intents SET state = ?, reason_code = ?, updated_at_utc = ? WHERE idempotency_key = ? AND state = 'reconciling'")
        .run(finalState, resampled.code, String(nowUtc || ''), norm.idempotencyKey);

      const row = db.prepare('SELECT ordinal FROM execution_intents WHERE idempotency_key = ?').get(norm.idempotencyKey);
      const evidencePayload = {
        ordinal: row.ordinal,
        idempotencyKey: norm.idempotencyKey,
        taskId: norm.taskId,
        sessionName: norm.sessionName,
        requestDigest: digest,
        state: finalState,
        reasonCode: resampled.code,
        atUtc: String(nowUtc || ''),
      };
      const payloadJson = JSON.stringify(evidencePayload);
      const entrySha = sha256Hex(payloadJson);
      db.prepare(`
        INSERT INTO execution_evidence_entries (idempotency_key, event_type, payload_json, entry_sha256, created_at_utc)
        VALUES (?, ?, ?, ?, ?)
      `).run(norm.idempotencyKey, finalState.toUpperCase(), payloadJson, entrySha, String(nowUtc || ''));

      return {
        early: false,
        ok: resampled.ok,
        code: resampled.code,
        state: finalState,
        ordinal: row.ordinal,
      };
    });

    if (committed.early && !committed.replay) return committed.result;

    // B3: Authoritative crash-consistent projection of committed SQLite rows to fsynced JSONL + manifest
    let manifest;
    try {
      manifest = syncEvidenceLogFromDb();
    } catch (err) {
      return {
        ok: false,
        outcome: 'EVIDENCE_INCOMPLETE',
        code: err?.code || 'EVIDENCE_SYNC_FAILED',
        state: committed.early ? committed.result.state : committed.state,
        ordinal: committed.early ? committed.result.ordinal : committed.ordinal,
      };
    }

    if (committed.replay) return committed.result;
    return {
      ok: committed.ok,
      outcome: 'NEW',
      code: committed.code,
      state: committed.state,
      ordinal: committed.ordinal,
      requestDigest: digest,
      manifest,
    };
  }

  return {
    db,
    admitExecutionIntent,
    appendEvidenceLogSafe,
    syncEvidenceLogFromDb,
    verifyEvidenceLogIntegrity,
    getIntent(idempotencyKey) {
      return db.prepare('SELECT * FROM execution_intents WHERE idempotency_key = ?').get(idempotencyKey) || null;
    },
    close() {
      db.close();
    },
  };
}
