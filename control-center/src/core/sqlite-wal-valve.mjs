import fsSync from 'node:fs';

/**
 * SQLite WAL Checkpoint Valve (adopted from MIT spannercg `src/db/wal-valve.ts`).
 * Prevents random disk stalls from default wal_autocheckpoint during bulk indexing
 * while bounding WAL growth via PASSIVE checkpoints at softCapBytes and TRUNCATE
 * backpressure at hardCapBytes (default 2x softCap).
 */
export function createWalValve({
  db,
  dbPath,
  softCapBytes = 16 * 1024 * 1024,
  hardCapBytes = 32 * 1024 * 1024,
  statSyncFn = fsSync.statSync,
} = {}) {
  const effectiveSoft = Math.max(1024, Number(softCapBytes) || 16 * 1024 * 1024);
  const effectiveHard = Math.max(effectiveSoft, Number(hardCapBytes) || effectiveSoft * 2);
  let sizeAtLastFullBackfill = 0;
  let checkpoints = 0;
  let passiveCheckpoints = 0;
  let truncateCheckpoints = 0;
  let backpressureEvents = 0;
  let lastWalBytes = 0;
  let lastCheckpointMode = 'NONE';

  const inspectWalBytes = () => {
    if (!dbPath) return 0;
    try {
      const st = statSyncFn(`${dbPath}-wal`);
      const size = Number(st?.size);
      return Number.isFinite(size) && size >= 0 ? size : 0;
    } catch {
      return 0;
    }
  };

  const initErrors = [];
  let effectiveJournalMode = null;
  let effectiveAutocheckpoint = null;

  const init = () => {
    if (db && typeof db.exec === 'function') {
      try { db.exec('PRAGMA journal_mode = WAL;'); } catch (err) { initErrors.push(`journal_mode:${err?.message || 'err'}`); }
      try { db.exec('PRAGMA wal_autocheckpoint = 0;'); } catch (err) { initErrors.push(`wal_autocheckpoint:${err?.message || 'err'}`); }
      try {
        const jm = db.prepare?.('PRAGMA journal_mode;')?.get?.();
        effectiveJournalMode = jm ? String(Object.values(jm)[0] ?? '') : null;
      } catch { /* ignore probe failure */ }
      try {
        const ac = db.prepare?.('PRAGMA wal_autocheckpoint;')?.get?.();
        effectiveAutocheckpoint = ac ? Number(Object.values(ac)[0]) : null;
      } catch { /* ignore probe failure */ }
    }
    const walBytes = inspectWalBytes();
    sizeAtLastFullBackfill = walBytes;
    lastWalBytes = walBytes;
    return walBytes;
  };

  const getStats = () => ({
    softCapBytes: effectiveSoft,
    hardCapBytes: effectiveHard,
    sizeAtLastFullBackfill,
    lastWalBytes,
    checkpoints,
    passiveCheckpoints,
    truncateCheckpoints,
    backpressureEvents,
    lastCheckpointMode,
    effectiveJournalMode,
    effectiveAutocheckpoint,
    initErrors: [...initErrors],
  });

  function checkpoint(mode) {
    const sql = 'PRAGMA wal_checkpoint(' + mode + ');';
    try {
      const row = db?.prepare ? db.prepare(sql).get() : db?.exec?.(sql);
      return { checkpointBusy: Boolean(row?.busy), checkpointedPages: row?.checkpointed ?? null, logPages: row?.log ?? null };
    } catch (err) {
      return { checkpointBusy: err.errcode === 5, checkpointedPages: null, logPages: null, checkpointError: err.message };
    }
  }

  const maybeCheckpoint = ({ force = false, afterBulkBackfill = false } = {}) => {
    const walBytes = inspectWalBytes();
    lastWalBytes = walBytes;
    const deltaBytes = Math.max(0, walBytes - sizeAtLastFullBackfill);

    if (walBytes >= effectiveHard) {
      backpressureEvents += 1;
      checkpoints += 1;
      truncateCheckpoints += 1;
      lastCheckpointMode = 'TRUNCATE';
      const result = checkpoint('TRUNCATE');
      const afterBytes = inspectWalBytes();
      if (!result.checkpointBusy && !result.checkpointError) {
        sizeAtLastFullBackfill = afterBytes;
      }
      lastWalBytes = afterBytes;
      return { ...result, walBytes: afterBytes, deltaBytes, mode: 'TRUNCATE', backpressure: true, stats: getStats() };
    }

    if (force || deltaBytes >= effectiveSoft) {
      checkpoints += 1;
      passiveCheckpoints += 1;
      lastCheckpointMode = 'PASSIVE';
      const result = checkpoint('PASSIVE');
      const afterBytes = inspectWalBytes();
      if (afterBulkBackfill && !result.checkpointBusy && !result.checkpointError) {
        sizeAtLastFullBackfill = afterBytes;
      }
      lastWalBytes = afterBytes;
      return { ...result, walBytes: afterBytes, deltaBytes, mode: 'PASSIVE', backpressure: false, stats: getStats() };
    }

    if (afterBulkBackfill) {
      sizeAtLastFullBackfill = walBytes;
    }
    lastCheckpointMode = 'NONE';
    return { walBytes, deltaBytes, mode: 'NONE', backpressure: false, stats: getStats() };
  };

  init();
  return { init, inspectWalBytes, maybeCheckpoint, getStats };
}

const walValveRegistry = new WeakMap();
const txDepthByDb = new WeakMap();

export function maybeCheckpointWal(db, dbPath, opts = {}) {
  const effectiveSoft = Math.max(1024, Number(opts.softCapBytes) || 16 * 1024 * 1024);
  const effectiveHard = Math.max(effectiveSoft, Number(opts.hardCapBytes) || effectiveSoft * 2);
  const keySignature = `${dbPath || ''}|${effectiveSoft}|${effectiveHard}`;
  let cached = db && typeof db === 'object' ? walValveRegistry.get(db) : null;
  if (!cached || cached.signature !== keySignature) {
    cached = { signature: keySignature, valve: createWalValve({ db, dbPath, ...opts }) };
    if (db && typeof db === 'object') walValveRegistry.set(db, cached);
  }
  return cached.valve.maybeCheckpoint(opts);
}

export function withImmediateTransaction(db, mutate) {
  const depth = txDepthByDb.get(db) || 0;
  if (depth > 0) {
    const sp = `sp_wal_valve_${depth}`;
    db.exec(`SAVEPOINT ${sp};`);
    txDepthByDb.set(db, depth + 1);
    try {
      const result = mutate();
      db.exec(`RELEASE SAVEPOINT ${sp};`);
      return result;
    } catch (err) {
      try { db.exec(`ROLLBACK TO SAVEPOINT ${sp};`); } catch { /* ignore */ }
      try { db.exec(`RELEASE SAVEPOINT ${sp};`); } catch { /* ignore */ }
      throw err;
    } finally {
      txDepthByDb.set(db, depth);
    }
  }

  db.exec('BEGIN IMMEDIATE');
  txDepthByDb.set(db, 1);
  try {
    const result = mutate();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (rollbackError) {
      if (!/no transaction is active/i.test(rollbackError.message)) throw rollbackError;
    }
    throw err;
  } finally {
    txDepthByDb.delete(db);
  }
}
