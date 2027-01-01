import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ArbiterError, openStrictSqliteDb, withImmediateTx } from '../ledger/db.mjs';
import { hardenNtfsDaclSync } from '../runtime/ntfs-acl.mjs';

const GENESIS_HASH = '0'.repeat(64);
const EMPTY_MARK = { count: 0, headHash: GENESIS_HASH };

function readOptional(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function validMark(mark) {
  return Number.isSafeInteger(mark?.count) && mark.count >= 0
    && typeof mark.headHash === 'string' && /^[0-9a-f]{64}$/.test(mark.headHash)
    && (mark.count !== 0 || mark.headHash === GENESIS_HASH);
}

function sameMark(first, second) {
  return first.count === second.count && first.headHash === second.headHash;
}

function writeJsonAtomically(file, value) {
  const stage = `${file}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(stage, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    hardenNtfsDaclSync(stage, { fresh: true });
    fs.renameSync(stage, file);
  } catch (error) {
    try {
      fs.rmSync(stage, { force: true });
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Audit state publication and staged file cleanup failed.');
    }
    throw error;
  }
}

function mutateAuditFile(file, flags, change) {
  const existed = fs.existsSync(file);
  const fd = fs.openSync(file, flags, 0o600);
  try {
    change(fd);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (!existed) {
    hardenNtfsDaclSync(file);
  }
}

function computeChainHash(prevHash, seq, payloadObj) {
  const serialized = JSON.stringify({ seq, prevHash, event: payloadObj });
  return crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/**
 * Append-only external NDJSON cryptographic audit ledger (`H(n) = sha256(seq || H(n-1) || event)`)
 * stored outside worker writable roots so tampering or line deletion is detected fail-closed.
 */
export class AuditTailLedger {
  constructor(filePath, { hwmFilePath = null } = {}) {
    if (!filePath) {
      throw new ArbiterError('ERR_AUDIT_TAIL_PATH_REQUIRED', 400, 'External NDJSON filePath is required.');
    }
    this.filePath = path.resolve(filePath);
    this.hwmFilePath = path.resolve(hwmFilePath || `${this.filePath}.hwm.json`);
    this.lockPath = `${this.filePath}.lock.sqlite`;
    this.pendingPath = `${this.filePath}.pending.json`;
    const files = [this.filePath, this.hwmFilePath, this.lockPath, this.pendingPath];
    if (new Set(files.map((file) => process.platform === 'win32' ? file.toLowerCase() : file)).size !== files.length) {
      throw new ArbiterError('ERR_AUDIT_TAIL_PATH_COLLISION', 400, 'Audit data, high-water mark, and coordination paths must be distinct.');
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.mkdirSync(path.dirname(this.hwmFilePath), { recursive: true });
  }

  #readHwm() {
    const raw = readOptional(this.hwmFilePath);
    if (raw === null) return EMPTY_MARK;
    let mark;
    try { mark = JSON.parse(raw.toString('utf8')); } catch { /* handled as invalid */ }
    if (!validMark(mark)) {
      throw new ArbiterError('ERR_AUDIT_HWM_INVALID', 409, 'The audit high-water mark is invalid.');
    }
    return mark;
  }

  #recoverPending() {
    const recorded = readOptional(this.pendingPath);
    if (recorded === null) return;
    const invalid = () => new ArbiterError('ERR_AUDIT_PENDING_INVALID', 409, 'The audit append cannot be recovered safely.');
    let pending;
    try { pending = JSON.parse(recorded.toString('utf8')); } catch { throw invalid(); }
    if (!validMark(pending?.before) || !validMark(pending.after) || pending.after.count <= pending.before.count
      || !Number.isSafeInteger(pending.offset) || pending.offset < 0 || typeof pending.bytes !== 'string') {
      throw invalid();
    }
    const expected = Buffer.from(pending.bytes, 'base64');
    if (expected.length === 0 || expected.toString('base64') !== pending.bytes) throw invalid();
    const raw = readOptional(this.filePath) ?? Buffer.alloc(0);
    const mark = this.#readHwm();
    const suffix = raw.subarray(pending.offset);
    const isComplete = suffix.length === expected.length;
    if (raw.length < pending.offset || suffix.length > expected.length || !expected.subarray(0, suffix.length).equals(suffix)
      || (!sameMark(mark, pending.before) && !(isComplete && sameMark(mark, pending.after)))
      || !this.#verifySnapshot(raw.subarray(0, pending.offset), pending.before).ok) {
      throw invalid();
    }
    if (isComplete) {
      if (!this.#verifySnapshot(raw, pending.after).ok) throw invalid();
      // The previous process may have stopped after the final write and before its flush.
      mutateAuditFile(this.filePath, 'r+', () => {});
      if (!sameMark(mark, pending.after)) writeJsonAtomically(this.hwmFilePath, pending.after);
    } else if (suffix.length > 0) {
      mutateAuditFile(this.filePath, 'r+', (fd) => fs.ftruncateSync(fd, pending.offset));
    }
    fs.unlinkSync(this.pendingPath);
  }

  appendEvent(eventObj = {}) {
    return this.appendEvents([eventObj])[0];
  }

  appendEvents(events) {
    if (!Array.isArray(events) || events.length === 0
      || Array.from(events).some((event) => !event || typeof event !== 'object' || Array.isArray(event))) {
      throw new ArbiterError('ERR_AUDIT_EVENTS_INVALID', 400, 'Expected a non-empty array of audit event objects.');
    }
    const lock = openStrictSqliteDb(this.lockPath, { requireForeignKeys: false });
    try {
      lock.exec('PRAGMA busy_timeout = 5000;');
      return withImmediateTx(lock, () => {
        this.#recoverPending();
        const raw = readOptional(this.filePath) ?? Buffer.alloc(0);
        const before = this.#readHwm();
        const check = this.#verifySnapshot(raw, before);
        if (!check.ok) {
          throw new ArbiterError('ERR_AUDIT_CHAIN_CORRUPTED', 409, `Cannot append to broken audit chain (${check.reason}).`, check);
        }
        let headHash = before.headHash;
        let count = before.count;
        const entries = events.map((event) => {
          const payload = JSON.parse(JSON.stringify({ ...event, recordedAtUtc: event.recordedAtUtc || new Date().toISOString() }));
          const seq = ++count;
          const prevHash = headHash;
          headHash = computeChainHash(prevHash, seq, payload);
          return { seq, prevHash, hash: headHash, event: payload };
        });
        const after = { count, headHash };
        const separator = raw.length > 0 && raw.at(-1) !== 10 ? '\n' : '';
        const bytes = Buffer.from(separator + entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n', 'utf8');
        writeJsonAtomically(this.pendingPath, { before, after, offset: raw.length, bytes: bytes.toString('base64') });
        mutateAuditFile(this.filePath, 'a', (fd) => fs.writeFileSync(fd, bytes));
        writeJsonAtomically(this.hwmFilePath, after);
        fs.unlinkSync(this.pendingPath);
        return entries;
      });
    } finally {
      lock.close();
    }
  }

  #readEntries(raw) {
    const lines = raw.toString('utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
    return lines.map((line, idx) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new ArbiterError('ERR_AUDIT_TAIL_CORRUPT_JSON', 409, `Corrupt NDJSON at audit line ${idx + 1}.`);
      }
    });
  }

  #verifySnapshot(raw, hwm) {
    const entries = this.#readEntries(raw);
    let expectedPrev = GENESIS_HASH;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      const expectedSeq = i + 1;
      if (e?.seq !== expectedSeq || e.prevHash !== expectedPrev) {
        return {
          ok: false,
          count: entries.length,
          brokenAtLine: expectedSeq,
          reason: e?.seq !== expectedSeq ? 'MISSING_OR_REORDERED_SEQ' : 'PREV_HASH_MISMATCH',
        };
      }
      const recomputed = computeChainHash(e.prevHash, e.seq, e.event);
      if (recomputed !== e.hash) {
        return {
          ok: false,
          count: entries.length,
          brokenAtLine: expectedSeq,
          reason: 'EVENT_PAYLOAD_TAMPERED',
        };
      }
      expectedPrev = e.hash;
    }
    if (entries.length !== hwm.count || expectedPrev !== hwm.headHash) {
      return {
        ok: false,
        count: entries.length,
        expectedCount: hwm.count,
        brokenAtLine: entries.length + 1,
        reason: 'AUDIT_SUFFIX_TRUNCATED',
      };
    }
    return { ok: true, count: entries.length, headHash: expectedPrev };
  }

  verifyChain() {
    if (fs.statSync(this.pendingPath, { throwIfNoEntry: false })) {
      return { ok: false, reason: 'AUDIT_APPEND_PENDING' };
    }
    const hwm = this.#readHwm();
    const raw = readOptional(this.filePath) ?? Buffer.alloc(0);
    return this.#verifySnapshot(raw, hwm);
  }
}
