#!/usr/bin/env node
/**
 * Anonymized logger for real Cross-IDE M1 paired handoff switches (Codex <-> AntiGravity).
 * Stores data outside Git under %LOCALAPPDATA%/DF-Studio/m1-pilot-log.json (or --log-path).
 * Never fabricates runs; enforces zero dropped constraints/statuses for pilot acceptance.
 */
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ORDER_ALIASES = new Map([
  ['manual-first', 'manual-first'],
  ['manual->M1', 'manual-first'],
  ['m1-first', 'm1-first'],
  ['M1->manual', 'm1-first'],
]);
function normalizeOrder(order) {
  return typeof order === 'string' && ORDER_ALIASES.has(order) ? ORDER_ALIASES.get(order) : null;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function getDefaultM1LogPath() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'DF-Studio', 'm1-pilot-log.json');
}

function parseStrictPositiveNumber(raw, errCode) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) throw new Error(errCode);
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) throw new Error(errCode);
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) throw new Error(errCode);
    return n;
  }
  throw new Error(errCode);
}

export function summarizeM1Pilot(pairs = []) {
  if (!Array.isArray(pairs)) {
    throw new Error('M1_CORRUPT_PAIRS_ARRAY');
  }
  const validated = [];
  let unknownDroppedPairs = 0;
  for (const p of pairs) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('M1_CORRUPT_ENTRY');
    const canonicalOrder = normalizeOrder(p.order);
    if (!canonicalOrder) throw new Error('M1_INVALID_ORDER');
    const tm = parseStrictPositiveNumber(p.tManualSec, 'M1_INVALID_TIMINGS');
    const t1 = parseStrictPositiveNumber(p.tM1Sec, 'M1_INVALID_TIMINGS');
    const drop = p.droppedItems;
    if (!Number.isFinite(tm) || tm <= 0 || !Number.isFinite(t1) || t1 <= 0) {
      throw new Error('M1_INVALID_TIMINGS');
    }
    if (drop === null) {
      unknownDroppedPairs += 1;
    } else if (typeof drop !== 'number' || !Number.isInteger(drop) || drop < 0) {
      throw new Error('M1_INVALID_DROPPED_COUNT');
    }
    validated.push({ order: canonicalOrder, tManualSec: tm, tM1Sec: t1, droppedItems: drop });
  }
  const gains = validated
    .map((p) => (p.tManualSec - p.tM1Sec) / p.tManualSec)
    .sort((a, b) => a - b);
  const medianGain = gains.length === 0
    ? null
    : (gains.length % 2 === 1
      ? gains[(gains.length - 1) / 2]
      : (gains[gains.length / 2 - 1] + gains[gains.length / 2]) / 2);
  const totalDropped = validated.reduce((sum, p) => sum + (p.droppedItems === null ? 0 : p.droppedItems), 0);
  const manualFirst = validated.filter((p) => p.order === 'manual-first').length;
  const m1First = validated.filter((p) => p.order === 'm1-first').length;
  const orderCounts = { 'manual-first': manualFirst, 'm1-first': m1First };
  const requiredPairs = 6;
  const counterbalanced = manualFirst >= Math.floor(requiredPairs / 2)
    && m1First >= Math.floor(requiredPairs / 2)
    && Math.abs(manualFirst - m1First) <= 1;
  let status = 'COLLECTING';
  let accepted = false;
  if (validated.length >= requiredPairs) {
    if (unknownDroppedPairs > 0) {
      status = 'INCOMPLETE_DROPPED_DATA';
      accepted = false;
    } else if (!counterbalanced) {
      status = 'IMBALANCED_ORDER';
      accepted = false;
    } else if (totalDropped === 0 && medianGain !== null && medianGain + 1e-12 >= 0.3) {
      status = 'ACCEPTED';
      accepted = true;
    } else {
      status = 'BELOW_TARGET';
      accepted = false;
    }
  }
  return {
    schemaVersion: 1,
    completedPairs: validated.length,
    requiredPairs,
    medianSpeedupRatio: medianGain === null ? null : Number(medianGain.toFixed(4)),
    medianSpeedupPct: medianGain === null ? null : Number((medianGain * 100).toFixed(1)),
    totalDroppedItems: totalDropped,
    unknownDroppedPairs,
    hasUnknownDropped: unknownDroppedPairs > 0,
    orderCounts,
    counterbalanced,
    accepted,
    status,
  };
}

function parseStrictNonNegInt(raw, errCode) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'boolean') throw new Error(errCode);
  if (typeof raw === 'string' && (!raw.trim() || !/^\d+$/.test(raw.trim()))) throw new Error(errCode);
  const n = Number(raw);
  if (typeof raw !== 'number' && typeof raw !== 'string') throw new Error(errCode);
  if (!Number.isInteger(n) || n < 0) throw new Error(errCode);
  return n;
}

async function clearStaleLock(lockPath) {
  try {
    const st = await fs.stat(lockPath);
    if (Date.now() - st.mtimeMs <= 30000) return;
    const firstRaw = await fs.readFile(lockPath, 'utf8');
    const first = JSON.parse(firstRaw);
    if (!first || !Number.isInteger(first.pid) || typeof first.token !== 'string') return;
    let alive = true;
    try {
      process.kill(first.pid, 0);
    } catch (err) {
      if (err?.code === 'ESRCH') alive = false;
    }
    if (alive) return;
    const second = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    if (second && second.token === first.token) {
      await fs.unlink(lockPath).catch((err) => { if (err?.code !== 'ENOENT') throw err; });
    }
  } catch {
    // best-effort stale lock cleanup
  }
}

async function acquireLock(logPath) {
  const lockPath = `${logPath}.lock`;
  const token = crypto.randomUUID();
  const started = Date.now();
  while (true) {
    let handle = null;
    try {
      handle = await fs.open(lockPath, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, token, createdAtUtc: new Date().toISOString() }), 'utf8');
      await handle.close();
      return { lockPath, token };
    } catch (err) {
      if (handle) await handle.close().catch(() => {});
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) throw err;
      await clearStaleLock(lockPath);
      if (Date.now() - started >= 10000) throw err;
      await sleep(25 + Math.floor(Math.random() * 76));
    }
  }
}

async function releaseLock(lockPath, lockToken) {
  try {
    const parsed = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    if (parsed && parsed.token === lockToken) {
      await fs.unlink(lockPath).catch((err) => { if (err?.code !== 'ENOENT') throw err; });
    }
  } catch {
    // lock already removed or unreadable
  }
}

export async function recordM1Pair({ logPath = getDefaultM1LogPath(), order, tManualSec, tM1Sec, droppedItems = null, note = '' }) {
  const canonicalOrder = normalizeOrder(order);
  if (!canonicalOrder) throw new Error('M1_INVALID_ORDER');
  const tm = parseStrictPositiveNumber(tManualSec, 'M1_INVALID_TIMINGS');
  const t1 = parseStrictPositiveNumber(tM1Sec, 'M1_INVALID_TIMINGS');
  const drop = parseStrictNonNegInt(droppedItems, 'M1_INVALID_DROPPED_COUNT');

  await fs.mkdir(path.dirname(logPath), { recursive: true });
  const { lockPath, token: lockToken } = await acquireLock(logPath);
  try {
    let data = { schemaVersion: 1, pairs: [] };
    try {
      const raw = await fs.readFile(logPath, 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.pairs)) {
        throw new Error('M1_CORRUPT_LOG_FILE');
      }
      data = parsed;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    const cleanNote = String(note || '').replace(/[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g, '').trim().slice(0, 140);
    const entry = {
      pairNumber: data.pairs.length + 1,
      order: canonicalOrder,
      tManualSec: tm,
      tM1Sec: t1,
      speedupPct: Number((((tm - t1) / tm) * 100).toFixed(1)),
      droppedItems: drop,
      note: cleanNote,
      recordedAtUtc: new Date().toISOString(),
    };
    data.pairs.push(entry);
    const summary = summarizeM1Pilot(data.pairs);
    const payload = { schemaVersion: 1, updatedAtUtc: entry.recordedAtUtc, summary, pairs: data.pairs };

    const tmp = `${logPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      let renamed = false;
      for (let attempt = 0; attempt < 10 && !renamed; attempt++) {
        try {
          await fs.rename(tmp, logPath);
          renamed = true;
        } catch (err) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(err?.code) || attempt === 9) throw err;
          await sleep(20 + Math.floor(Math.random() * 61));
        }
      }
    } catch (err) {
      await fs.unlink(tmp).catch(() => {});
      throw err;
    }
    return payload;
  } finally {
    await releaseLock(lockPath, lockToken);
  }
}

function parseCliArgs(argv) {
  const action = argv[0] || 'status';
  if (action !== 'status' && action !== 'record') {
    throw new Error(`M1_UNKNOWN_ACTION:${action}`);
  }
  const opts = { action };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    let key = null;
    if (a === '--log-path') key = 'logPath';
    else if (a === '--order') key = 'order';
    else if (a === '--manual-sec') key = 'tManualSec';
    else if (a === '--m1-sec') key = 'tM1Sec';
    else if (a === '--dropped') key = 'droppedItems';
    else if (a === '--note') key = 'note';
    else throw new Error(`M1_UNKNOWN_FLAG:${a}`);

    if (i + 1 >= argv.length) throw new Error(`M1_MISSING_FLAG_VALUE:${a}`);
    const value = argv[i + 1];
    if (key !== 'note' && typeof value === 'string' && value.startsWith('--')) {
      throw new Error(`M1_MISSING_FLAG_VALUE:${a}`);
    }
    if (key === 'note' && typeof value === 'string' && /^--(?:log-path|order|manual-sec|m1-sec|dropped|note)(?:=|$)/.test(value)) {
      throw new Error(`M1_MISSING_FLAG_VALUE:${a}`);
    }
    opts[key] = value;
    i += 1;
  }
  return opts;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const opts = parseCliArgs(process.argv.slice(2));
  const logPath = opts.logPath || getDefaultM1LogPath();
  if (opts.action === 'record') {
    const res = await recordM1Pair({ ...opts, logPath });
    console.log(JSON.stringify(res.summary, null, 2));
  } else {
    let pairs = [];
    try {
      const raw = await fs.readFile(logPath, 'utf8');
      let parsed;
      try {
        parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      } catch {
        throw new Error('M1_CORRUPT_LOG_FILE');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.pairs)) {
        throw new Error('M1_CORRUPT_LOG_FILE');
      }
      pairs = parsed.pairs;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    console.log(JSON.stringify({ logPath, ...summarizeM1Pilot(pairs) }, null, 2));
  }
}
