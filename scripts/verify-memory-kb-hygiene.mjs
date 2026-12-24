#!/usr/bin/env node
/**
 * Unified Memory & KB Hygiene / Federated Search / Zero-MCP Memory-Pack / Scorecard CLI.
 * Zero external npm dependencies (pure Node 24 stdlib + built-in `node:sqlite`).
 *
 * Modes:
 *   --hygiene                  Run contradiction + expiry hygiene check over Local KB (+ optional --shared-kb)
 *   --search "<query>"         Read-only federated search (Local KB + Shared Obsidian KB + Auto-Calibrate) with Authority-Aware RRF (<=3 / <=500t)
 *   --pack "<query>"           Build zero-MCP memory-pack (<=450t, Markdown + JSON)
 *   --scorecard                Emit honest Zero-Escape + Memory Health JSON scorecard (`defined: false` / `null` when denominator missing)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { detectKbContradictions } from '../control-center/src/core/kb-contradiction-guard.mjs';
import { extractLiteralClaims } from '../control-center/src/core/claim-grounding.mjs';
import { buildUnifiedMemoryPack, estimateTokens } from '../orchestrator/src/context/context-compiler.mjs';

const AUTHORITY_WEIGHTS = Object.freeze({
  policy_lock: 1.6,
  accepted: 1.35,
  active_guard: 1.3,
  documentation: 1.15,
  candidate_shadow: 0.85,
  working_note: 0.75,
  draft_unverified: 0.35,
  quarantine: 0.35,
});

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const k = t.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      rest.push(t);
    }
  }
  return { flags, rest };
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function tokenizeQuery(q) {
  return String(q || '')
    .toLowerCase()
    .split(/[^a-zа-яё0-9_-]+/i)
    .filter((t) => t.length >= 2);
}

function lexicalScore(tokens, text) {
  if (tokens.length === 0) return 0;
  const hay = String(text || '').toLowerCase();
  let hits = 0;
  for (const t of tokens) {
    if (hay.includes(t)) hits += 1;
  }
  return hits / tokens.length;
}

function loadKbCorpus(kbRoot, sourceTag, { includeDraft = false } = {}) {
  if (!kbRoot || !fs.existsSync(kbRoot)) return [];
  const catPath = path.join(kbRoot, 'knowledge', 'catalog.json');
  const cat = readJsonSafe(catPath);
  const out = [];
  if (cat && Array.isArray(cat.records)) {
    for (const r of cat.records) {
      const status = String(r.status || 'draft');
      if (!includeDraft && status !== 'accepted' && status !== 'reviewed') continue;
      let body = '';
      if (r.path) {
        const abs = path.join(kbRoot, r.path);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          try {
            body = fs.readFileSync(abs, 'utf8').slice(0, 8192);
          } catch { /* ignore unreadable */ }
        }
      }
      out.push({
        id: String(r.id || r.path || ''),
        source: sourceTag,
        authority: status === 'accepted' ? 'accepted' : 'draft_unverified',
        title: String(r.title || r.id || ''),
        path: String(r.path || ''),
        body,
        originProject: String(r.originProject || sourceTag),
        expiresAt: r.expiresAt || null,
        status,
      });
    }
  }
  // Include proposals/notes as working_note only when includeDraft=true (or for search visibility labeled clearly)
  if (includeDraft) {
    const notesDir = path.join(kbRoot, 'notes');
    if (fs.existsSync(notesDir)) {
      const walk = (d) => {
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, ent.name);
          if (ent.isDirectory()) walk(full);
          else if (ent.isFile() && ent.name.endsWith('.md') && ent.name.toLowerCase() !== 'readme.md') {
            try {
              const body = fs.readFileSync(full, 'utf8').slice(0, 8192);
              const rel = path.relative(kbRoot, full).replace(/\\/g, '/');
              out.push({
                id: rel,
                source: sourceTag,
                authority: 'working_note',
                title: ent.name.replace(/\.md$/i, ''),
                path: rel,
                body,
                originProject: sourceTag,
                expiresAt: null,
                status: 'note',
              });
            } catch { /* ignore */ }
          }
        }
      };
      walk(notesDir);
    }
  }
  return out;
}

function resolveDefaultAcDb() {
  const envPath = String(process.env.AUTO_CALIBRATE_DB || '').trim();
  if (envPath) return path.resolve(envPath);
  const base = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'auto-calibrate', 'memory.sqlite');
}

function loadAcInstincts(acDbPath, { includeQuarantine = false } = {}) {
  const target = acDbPath || resolveDefaultAcDb();
  if (!target || !fs.existsSync(target)) {
    return { available: false, rows: [], total: 0, active: 0, candidate: 0, quarantine: 0, prevented: 0, hits: 0 };
  }
  let db = null;
  try {
    db = new DatabaseSync(target, { readOnly: true });
    const hasTable = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='instincts'").get();
    if (!hasTable) {
      return { available: false, rows: [], total: 0, active: 0, candidate: 0, quarantine: 0, prevented: 0, hits: 0 };
    }
    const all = db.prepare('SELECT * FROM instincts').all();
    const active = all.filter((r) => r.stage === 'ACTIVE' && !Number(r.blocked || 0)).length;
    const candidate = all.filter((r) => r.stage === 'CANDIDATE' && !Number(r.blocked || 0)).length;
    const quarantine = all.filter((r) => r.stage === 'QUARANTINE').length;
    const prevented = all.reduce((s, r) => s + Number(r.prevented_count || 0), 0);
    const hits = all.reduce((s, r) => s + Number(r.hits || 0), 0);
    const allowed = new Set(includeQuarantine ? ['ACTIVE', 'CANDIDATE', 'QUARANTINE'] : ['ACTIVE', 'CANDIDATE']);
    const rows = all
      .filter((r) => !Number(r.blocked || 0) && allowed.has(r.stage))
      .map((r) => ({
        id: String(r.id),
        source: 'auto-calibrate',
        authority: r.stage === 'ACTIVE' ? 'active_guard' : (r.stage === 'CANDIDATE' ? 'candidate_shadow' : 'quarantine'),
        title: String(r.trigger_text || r.id).slice(0, 80),
        path: String(r.fingerprint || r.id),
        body: `${r.trigger_text || ''} ${r.guard_text || ''}`,
        guard: String(r.guard_text || ''),
        fingerprint: String(r.fingerprint || ''),
        shadow: r.stage === 'CANDIDATE',
        originProject: String(r.scope || 'global'),
        expiresAt: null,
        status: String(r.stage),
      }));
    return { available: true, rows, total: all.length, active, candidate, quarantine, prevented, hits };
  } catch {
    return { available: false, rows: [], total: 0, active: 0, candidate: 0, quarantine: 0, prevented: 0, hits: 0 };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export function runHygieneCheck({ repoRoot, sharedKbRoot = '', nowMs = Date.now() } = {}) {
  const localRecords = loadKbCorpus(repoRoot, 'local-kb', { includeDraft: false });
  const sharedRecords = sharedKbRoot ? loadKbCorpus(sharedKbRoot, 'shared-obsidian', { includeDraft: false }) : [];
  const all = [...localRecords, ...sharedRecords];

  const expired = all
    .filter((r) => r.expiresAt && Number.isFinite(Date.parse(r.expiresAt)) && Date.parse(r.expiresAt) < nowMs)
    .map((r) => ({ id: r.id, source: r.source, expiresAt: r.expiresAt }));

  const guardRes = detectKbContradictions(all.map((r) => ({
    id: `${r.source}:${r.id}`,
    title: r.title,
    body: r.body,
    status: r.status,
  })));
  const rawContradictions = Array.isArray(guardRes?.contradictions) ? guardRes.contradictions : [];
  const highSeverity = rawContradictions.filter((c) => c.severity === 'high' || c.severity === 'error');
  const noise = rawContradictions.filter((c) => c.severity !== 'high' && c.severity !== 'error');
  let claimCount = 0;
  for (const r of all) {
    try { claimCount += extractLiteralClaims(`${r.title}\n${r.body}`).size; } catch { /* ignore */ }
  }

  return {
    schema: 'kb-hygiene/v1',
    corpora: {
      localKb: { records: localRecords.length },
      sharedObsidian: { configured: Boolean(sharedKbRoot), records: sharedRecords.length },
    },
    expired,
    claimsIndexed: claimCount,
    contradictions: {
      block: highSeverity.length,
      noise: noise.length,
      total: rawContradictions.length,
      items: rawContradictions.slice(0, 20),
    },
    gate: expired.length === 0 ? 'PASS' : 'WARN_EXPIRED',
  };
}

export function runFederatedSearch({
  query,
  repoRoot,
  sharedKbRoot = '',
  acDbPath = '',
  limit = 3,
  tokenBudget = 500,
  includeDraft = false,
  includeQuarantine = false,
} = {}) {
  const tokens = tokenizeQuery(query);
  const maxItems = Math.min(3, Math.max(1, Number(limit) || 3));
  const budget = Math.min(500, Math.max(120, Number(tokenBudget) || 500));

  const localItems = loadKbCorpus(repoRoot, 'local-kb', { includeDraft });
  const sharedItems = sharedKbRoot ? loadKbCorpus(sharedKbRoot, 'shared-obsidian', { includeDraft }) : [];
  const ac = loadAcInstincts(acDbPath, { includeQuarantine });

  const sources = [
    { name: 'local-kb', weight: 1.15, items: localItems },
    { name: 'shared-obsidian', weight: 1.0, items: sharedItems },
    { name: 'auto-calibrate', weight: 0.95, items: ac.rows },
  ];

  const scores = new Map();
  for (const src of sources) {
    const ranked = src.items
      .map((item) => ({ item, lex: lexicalScore(tokens, `${item.title} ${item.path} ${item.body}`) }))
      .filter((x) => x.lex > 0)
      .sort((a, b) => b.lex - a.lex || String(a.item.id).localeCompare(String(b.item.id)));

    ranked.forEach(({ item, lex }, idx) => {
      const alpha = AUTHORITY_WEIGHTS[item.authority] ?? 0.5;
      const rrf = src.weight * ((alpha * (0.5 + lex)) / (60 + idx + 1));
      const key = `${item.id}`.toLowerCase();
      const prev = scores.get(key);
      if (!prev || rrf > prev.score) {
        scores.set(key, {
          score: Number((prev ? prev.score + rrf : rrf).toFixed(6)),
          item,
          alsoIn: prev ? [...new Set([...prev.alsoIn, src.name])] : [src.name],
        });
      }
    });
  }

  const ordered = [...scores.values()].sort((a, b) => b.score - a.score);
  const results = [];
  let usedTokens = 0;
  for (const entry of ordered) {
    if (results.length >= maxItems) break;
    const { item, score, alsoIn } = entry;
    const snippetRaw = (item.guard || item.body.replace(/\s+/g, ' ').trim()).slice(0, 140);
    const card = {
      id: item.id,
      source: item.source,
      authority: item.authority,
      originProject: item.originProject,
      path: item.path,
      title: item.title.slice(0, 80),
      snippet: snippetRaw,
      score,
      alsoIn,
      ...(item.expiresAt ? { expiresAt: item.expiresAt } : {}),
    };
    const cost = estimateTokens(JSON.stringify(card));
    if (results.length > 0 && usedTokens + cost > budget) continue;
    usedTokens += cost;
    results.push(card);
  }

  return {
    schema: 'kb-federated-search/v1',
    query,
    count: results.length,
    limit: maxItems,
    tokenBudget: budget,
    tokensUsed: usedTokens,
    acStatus: { available: ac.available, active: ac.active, candidate: ac.candidate, quarantine: ac.quarantine },
    results,
  };
}

export function buildScorecard({ repoRoot, sharedKbRoot = '', acDbPath = '' } = {}) {
  const reg = readJsonSafe(path.join(repoRoot, 'config', 'audit-registry.json')) || {};
  const defects = Array.isArray(reg.defects) ? reg.defects : [];
  const escaped = Array.isArray(reg.escapedDefects) ? reg.escapedDefects : [];
  const p0 = defects.filter((d) => d.severity === 'P0');
  const p0WithGuard = p0.filter((d) => Boolean(d.guardId));
  const withProof = defects.filter((d) => d.regressionProof && d.regressionProof !== 'none');
  const ac = loadAcInstincts(acDbPath, { includeQuarantine: true });
  const hygiene = runHygieneCheck({ repoRoot, sharedKbRoot });

  const prevDenom = ac.active > 0 ? (ac.hits + ac.prevented) : 0;
  return {
    schema: 'zero-escape-memory-scorecard/v1',
    generatedAtUtc: new Date().toISOString(),
    blocking: {
      p0GuardCoverage: {
        pass: p0.length > 0 ? p0WithGuard.length === p0.length : true,
        covered: p0WithGuard.length,
        total: p0.length,
      },
      regressionProofCount: { covered: withProof.length, total: defects.length },
      escapeIntakeCount: escaped.length,
      expiredCanonRecords: hygiene.expired.length,
    },
    memoryHealth: {
      autoCalibrate: {
        available: ac.available,
        total: ac.total,
        active: ac.active,
        candidate: ac.candidate,
        quarantine: ac.quarantine,
      },
      preventionRate: {
        value: prevDenom > 0 ? Number(((ac.prevented / prevDenom) * 100).toFixed(1)) : null,
        defined: ac.active > 0 && prevDenom > 0,
        activeLessons: ac.active,
      },
      recallPrecisionAt3: { value: null, defined: false, reason: 'requires_labeled_eval_set' },
      kbHygiene: hygiene,
    },
  };
}

function main() {
  const { flags, rest } = parseArgs(process.argv.slice(2));
  const repoRoot = flags['repo-root']
    ? path.resolve(String(flags['repo-root']))
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const sharedKbRoot = flags['shared-kb'] ? path.resolve(String(flags['shared-kb'])) : '';
  const acDbPath = flags['ac-db'] ? path.resolve(String(flags['ac-db'])) : '';

  if (flags.search) {
    const query = String(flags.search === true ? rest.join(' ') : flags.search).trim();
    const res = runFederatedSearch({
      query,
      repoRoot,
      sharedKbRoot,
      acDbPath,
      limit: Number(flags.limit || 3),
      tokenBudget: Number(flags.budget || 500),
      includeDraft: Boolean(flags['include-draft']),
      includeQuarantine: Boolean(flags['include-quarantine']),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (flags.pack) {
    const query = String(flags.pack === true ? rest.join(' ') : flags.pack).trim();
    const fed = runFederatedSearch({
      query,
      repoRoot,
      sharedKbRoot,
      acDbPath,
      limit: 3,
      tokenBudget: 450,
      includeDraft: Boolean(flags['include-draft']),
    });
    const guards = fed.results
      .filter((r) => r.source === 'auto-calibrate')
      .map((r) => ({ id: r.id, fp: r.path, shadow: r.authority !== 'active_guard', rule: r.snippet }));
    const refs = fed.results
      .filter((r) => r.source !== 'auto-calibrate')
      .map((r) => ({ id: r.id, src: r.source, path: r.path || r.id, note: r.title }));
    const pack = buildUnifiedMemoryPack({
      taskId: String(flags.task || ''),
      riskLevel: String(flags.risk || 'L1'),
      guards,
      refs,
      maxTokens: Number(flags.budget || 450),
    });
    if (flags.format === 'md') {
      console.log(pack.markdown);
    } else {
      console.log(JSON.stringify(pack, null, 2));
    }
    return;
  }

  if (flags.scorecard) {
    console.log(JSON.stringify(buildScorecard({ repoRoot, sharedKbRoot, acDbPath }), null, 2));
    return;
  }

  const report = runHygieneCheck({ repoRoot, sharedKbRoot });
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
