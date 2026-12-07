import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ArbiterError } from '../ledger/db.mjs';

const GENESIS_HASH = '0'.repeat(64);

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
    this.lockPath = `${this.filePath}.lock`;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.mkdirSync(path.dirname(this.hwmFilePath), { recursive: true });
  }

  #readHwm() {
    if (!fs.existsSync(this.hwmFilePath)) return { count: 0, headHash: GENESIS_HASH };
    return JSON.parse(fs.readFileSync(this.hwmFilePath, 'utf8'));
  }

  #writeHwm(count, headHash) {
    fs.writeFileSync(this.hwmFilePath, JSON.stringify({ count, headHash }), 'utf8');
  }

  appendEvent(eventObj = {}) {
    const fd = fs.openSync(this.lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR);
    try {
      const check = this.verifyChain();
      if (!check.ok) {
        throw new ArbiterError('ERR_AUDIT_CHAIN_CORRUPTED', 409, `Cannot append to broken audit chain (${check.reason}).`, check);
      }
      const existing = this.#readEntries();
      const seq = existing.length + 1;
      const prevHash = existing.length === 0 ? GENESIS_HASH : existing[existing.length - 1].hash;
      const payload = {
        ...eventObj,
        recordedAtUtc: eventObj.recordedAtUtc || new Date().toISOString(),
      };
      const hash = computeChainHash(prevHash, seq, payload);
      const entry = { seq, prevHash, hash, event: payload };
      fs.appendFileSync(this.filePath, JSON.stringify(entry) + '\n', 'utf8');
      this.#writeHwm(seq, hash);
      return entry;
    } finally {
      fs.closeSync(fd);
      fs.rmSync(this.lockPath, { force: true });
    }
  }

  #readEntries() {
    if (!fs.existsSync(this.filePath)) return [];
    const raw = fs.readFileSync(this.filePath, 'utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    return lines.map((line, idx) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new ArbiterError('ERR_AUDIT_TAIL_CORRUPT_JSON', 409, `Corrupt NDJSON at audit line ${idx + 1}.`);
      }
    });
  }

  verifyChain() {
    const hwm = this.#readHwm();
    const entries = this.#readEntries();
    let expectedPrev = GENESIS_HASH;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      const expectedSeq = i + 1;
      if (e.seq !== expectedSeq || e.prevHash !== expectedPrev) {
        return {
          ok: false,
          count: entries.length,
          brokenAtLine: expectedSeq,
          reason: e.seq !== expectedSeq ? 'MISSING_OR_REORDERED_SEQ' : 'PREV_HASH_MISMATCH',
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
    if (entries.length < hwm.count || expectedPrev !== hwm.headHash) {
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
}
