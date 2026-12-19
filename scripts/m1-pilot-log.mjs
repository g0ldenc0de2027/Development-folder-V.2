#!/usr/bin/env node
/**
 * Anonymized logger for real Cross-IDE M1 paired handoff switches (Codex <-> AntiGravity).
 * Stores data outside Git under %LOCALAPPDATA%/DF-Studio/m1-pilot-log.json (or --log-path).
 * Never fabricates runs; enforces zero dropped constraints/statuses for pilot acceptance.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_ORDERS = new Set(['manual->M1', 'M1->manual']);

export function getDefaultM1LogPath() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'DF-Studio', 'm1-pilot-log.json');
}

export function summarizeM1Pilot(pairs = []) {
  if (!Array.isArray(pairs)) {
    throw new Error('M1_CORRUPT_PAIRS_ARRAY');
  }
  const validated = [];
  for (const p of pairs) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('M1_CORRUPT_ENTRY');
    const tm = Number(p.tManualSec);
    const t1 = Number(p.tM1Sec);
    const drop = p.droppedItems;
    if (!Number.isFinite(tm) || tm <= 0 || !Number.isFinite(t1) || t1 <= 0) {
      throw new Error('M1_INVALID_TIMINGS');
    }
    if (typeof drop !== 'number' || !Number.isInteger(drop) || drop < 0) {
      throw new Error('M1_INVALID_DROPPED_COUNT');
    }
    validated.push({ tManualSec: tm, tM1Sec: t1, droppedItems: drop });
  }
  const gains = validated
    .map((p) => (p.tManualSec - p.tM1Sec) / p.tManualSec)
    .sort((a, b) => a - b);
  const medianGain = gains.length === 0
    ? null
    : (gains.length % 2 === 1
      ? gains[(gains.length - 1) / 2]
      : (gains[gains.length / 2 - 1] + gains[gains.length / 2]) / 2);
  const totalDropped = validated.reduce((sum, p) => sum + p.droppedItems, 0);
  const requiredPairs = 6;
  const accepted = validated.length >= requiredPairs && medianGain !== null && medianGain >= 0.3 && totalDropped === 0;
  return {
    schemaVersion: 1,
    completedPairs: validated.length,
    requiredPairs,
    medianSpeedupRatio: medianGain === null ? null : Number(medianGain.toFixed(4)),
    medianSpeedupPct: medianGain === null ? null : Number((medianGain * 100).toFixed(1)),
    totalDroppedItems: totalDropped,
    status: accepted ? 'ACCEPTED' : (validated.length >= requiredPairs ? 'BELOW_TARGET' : 'COLLECTING'),
  };
}

function parseStrictNonNegInt(raw, errCode) {
  if (raw === undefined) return 0;
  if (typeof raw === 'string' && !/^\d+$/.test(raw.trim())) throw new Error(errCode);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(errCode);
  return n;
}

export async function recordM1Pair({ logPath = getDefaultM1LogPath(), order, tManualSec, tM1Sec, droppedItems = 0, note = '' }) {
  if (!VALID_ORDERS.has(order)) throw new Error('M1_INVALID_ORDER');
  if (typeof tManualSec === 'string' && !tManualSec.trim()) throw new Error('M1_INVALID_TIMINGS');
  if (typeof tM1Sec === 'string' && !tM1Sec.trim()) throw new Error('M1_INVALID_TIMINGS');
  const tm = Number(tManualSec);
  const t1 = Number(tM1Sec);
  const drop = parseStrictNonNegInt(droppedItems, 'M1_INVALID_DROPPED_COUNT');
  if (!Number.isFinite(tm) || tm <= 0 || !Number.isFinite(t1) || t1 <= 0) {
    throw new Error('M1_INVALID_TIMINGS');
  }

  let data = { schemaVersion: 1, pairs: [] };
  try {
    const raw = await fs.readFile(logPath, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.pairs)) {
      throw new Error('M1_CORRUPT_LOG_FILE');
    }
    data = parsed;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const cleanNote = String(note || '').replace(/[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g, '').trim().slice(0, 140);
  const entry = {
    pairNumber: data.pairs.length + 1,
    order,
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

  await fs.mkdir(path.dirname(logPath), { recursive: true });
  const tmp = `${logPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, logPath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
  return payload;
}

function parseCliArgs(argv) {
  const action = argv[0] || 'status';
  if (action !== 'status' && action !== 'record') {
    throw new Error(`M1_UNKNOWN_ACTION:${action}`);
  }
  const opts = { action };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--log-path') opts.logPath = argv[++i];
    else if (a === '--order') opts.order = argv[++i];
    else if (a === '--manual-sec') opts.tManualSec = argv[++i];
    else if (a === '--m1-sec') opts.tM1Sec = argv[++i];
    else if (a === '--dropped') opts.droppedItems = argv[++i];
    else if (a === '--note') opts.note = argv[++i];
    else throw new Error(`M1_UNKNOWN_FLAG:${a}`);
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
      const parsed = JSON.parse((await fs.readFile(logPath, 'utf8')).replace(/^\uFEFF/, ''));
      if (Array.isArray(parsed?.pairs)) pairs = parsed.pairs;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    console.log(JSON.stringify({ logPath, ...summarizeM1Pilot(pairs) }, null, 2));
  }
}
