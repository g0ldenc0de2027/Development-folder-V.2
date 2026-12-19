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
  const list = Array.isArray(pairs) ? pairs : [];
  const gains = list
    .map((p) => (p.tManualSec > 0 ? (p.tManualSec - p.tM1Sec) / p.tManualSec : 0))
    .sort((a, b) => a - b);
  const medianGain = gains.length === 0
    ? null
    : (gains.length % 2 === 1
      ? gains[(gains.length - 1) / 2]
      : (gains[gains.length / 2 - 1] + gains[gains.length / 2]) / 2);
  const totalDropped = list.reduce((sum, p) => sum + Number(p.droppedItems || 0), 0);
  const requiredPairs = 6;
  const accepted = list.length >= requiredPairs && medianGain !== null && medianGain >= 0.3 && totalDropped === 0;
  return {
    schemaVersion: 1,
    completedPairs: list.length,
    requiredPairs,
    medianSpeedupRatio: medianGain === null ? null : Number(medianGain.toFixed(4)),
    medianSpeedupPct: medianGain === null ? null : Number((medianGain * 100).toFixed(1)),
    totalDroppedItems: totalDropped,
    status: accepted ? 'ACCEPTED' : (list.length >= requiredPairs ? 'BELOW_TARGET' : 'COLLECTING'),
  };
}

export async function recordM1Pair({ logPath = getDefaultM1LogPath(), order, tManualSec, tM1Sec, droppedItems = 0, note = '' }) {
  if (!VALID_ORDERS.has(order)) throw new Error('M1_INVALID_ORDER');
  const tm = Number(tManualSec);
  const t1 = Number(tM1Sec);
  const drop = Number(droppedItems);
  if (!Number.isFinite(tm) || tm <= 0 || !Number.isFinite(t1) || t1 <= 0) {
    throw new Error('M1_INVALID_TIMINGS');
  }
  if (!Number.isInteger(drop) || drop < 0) {
    throw new Error('M1_INVALID_DROPPED_COUNT');
  }

  let data = { schemaVersion: 1, pairs: [] };
  try {
    const raw = await fs.readFile(logPath, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (Array.isArray(parsed?.pairs)) data = parsed;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const entry = {
    pairNumber: data.pairs.length + 1,
    order,
    tManualSec: tm,
    tM1Sec: t1,
    speedupPct: Number((((tm - t1) / tm) * 100).toFixed(1)),
    droppedItems: drop,
    note: String(note || '').trim().slice(0, 140),
    recordedAtUtc: new Date().toISOString(),
  };
  data.pairs.push(entry);
  const summary = summarizeM1Pilot(data.pairs);
  const payload = { schemaVersion: 1, updatedAtUtc: entry.recordedAtUtc, summary, pairs: data.pairs };

  await fs.mkdir(path.dirname(logPath), { recursive: true });
  const tmp = `${logPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, logPath);
  return payload;
}

function parseCliArgs(argv) {
  const opts = { action: argv[0] || 'status' };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--log-path') opts.logPath = argv[++i];
    else if (a === '--order') opts.order = argv[++i];
    else if (a === '--manual-sec') opts.tManualSec = argv[++i];
    else if (a === '--m1-sec') opts.tM1Sec = argv[++i];
    else if (a === '--dropped') opts.droppedItems = argv[++i];
    else if (a === '--note') opts.note = argv[++i];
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
