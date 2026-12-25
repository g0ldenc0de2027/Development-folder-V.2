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
import { scanCatalogContradictions } from '../control-center/src/core/kb-contradiction-guard.mjs';
import { extractLiteralClaims } from '../control-center/src/core/claim-grounding.mjs';
import { buildUnifiedMemoryPack, estimateTokens } from '../orchestrator/src/context/context-compiler.mjs';
import { openKbLineage } from './lib/kb-lineage.mjs';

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

function isCatalogValid(kbRoot) {
  if (!kbRoot) return false;
  const catalog = readJsonSafe(path.join(kbRoot, 'knowledge', 'catalog.json'));
  return Boolean(catalog && typeof catalog === 'object' && Array.isArray(catalog.records));
}

const RU_EN_STOP = new Set(['для', 'при', 'или', 'что', 'это', 'как', 'так', 'без', 'под', 'над', 'еще', 'все', 'его', 'их', 'the', 'and', 'for', 'with', 'not', 'from']);

function stemToken(word) {
  let w = String(word || '').toLowerCase().replace(/ё/g, 'е');
  if (w.length >= 6 && /^[а-я]+$/.test(w)) {
    w = w.replace(/(?:ами|ями|ому|ему|ого|его|ыми|ими|ить|ать|ять|ться|ся|ия|ие|ию|ии|ой|ей|ых|их|ов|ев|ом|ем|ая|яя|ое|ее|ые|ут|ют|ат|ят|и|ы|а|я|у|ю|е|о)$/, '');
    if (w.length < 4) w = String(word).toLowerCase().replace(/ё/g, 'е').slice(0, 4);
  } else if (w.length >= 6 && /^[a-z]+$/.test(w)) {
    w = w.replace(/(?:ing|tion|ment|ness|ed|es|s)$/, '');
    if (w.length < 4) w = String(word).toLowerCase().slice(0, 4);
  }
  return w;
}

function tokenizeQuery(q) {
  return String(q || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .split(/[^a-zа-я0-9_-]+/i)
    .filter((t) => t.length >= 2 && !RU_EN_STOP.has(t))
    .map(stemToken);
}

function lexicalScore(tokens, text) {
  if (tokens.length === 0) return 0;
  const hay = String(text || '').toLowerCase().replace(/ё/g, 'е');
  let hits = 0;
  for (const t of tokens) {
    if (hay.includes(t)) hits += 1;
  }
  return hits / tokens.length;
}

function loadKbCorpus(kbRoot, sourceTag, { includeDraft = false, asOfMs = null } = {}) {
  if (!kbRoot || !fs.existsSync(kbRoot)) return [];
  const catPath = path.join(kbRoot, 'knowledge', 'catalog.json');
  const cat = readJsonSafe(catPath);
  const out = [];
  if (cat && Array.isArray(cat.records)) {
    for (const r of cat.records) {
      const status = String(r.status || 'draft');
      if (!includeDraft && status !== 'accepted' && status !== 'reviewed') continue;
      // Bitemporal asOf slicing: exclude records not yet valid/created at asOfMs
      if (asOfMs !== null) {
        const validFromRaw = r.validFrom || r.createdAt || r.updatedAt || null;
        if (validFromRaw && Number.isFinite(Date.parse(validFromRaw)) && Date.parse(validFromRaw) > asOfMs) {
          continue;
        }
        const supersededRaw = r.supersededAt || null;
        if (supersededRaw && Number.isFinite(Date.parse(supersededRaw)) && Date.parse(supersededRaw) <= asOfMs) {
          continue;
        }
      }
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
        validFrom: r.validFrom || r.createdAt || null,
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

export function runHygieneCheck({ repoRoot, sharedKbRoot = '', nowMs = Date.now(), asOf = null } = {}) {
  const asOfMs = asOf && Number.isFinite(Date.parse(asOf)) ? Date.parse(asOf) : null;
  const effectiveNow = asOfMs !== null ? asOfMs : nowMs;
  const localRecords = loadKbCorpus(repoRoot, 'local-kb', { includeDraft: false, asOfMs });
  const sharedRecords = sharedKbRoot ? loadKbCorpus(sharedKbRoot, 'shared-obsidian', { includeDraft: false, asOfMs }) : [];
  const localCatalogValid = Boolean(repoRoot) && isCatalogValid(repoRoot);
  const all = [...localRecords, ...sharedRecords];

  const expired = all
    .filter((r) => r.expiresAt && Number.isFinite(Date.parse(r.expiresAt)) && Date.parse(r.expiresAt) < effectiveNow)
    .map((r) => ({ id: r.id, source: r.source, expiresAt: r.expiresAt }));

  const guardRes = scanCatalogContradictions(all.map((r) => ({
    id: `${r.source}:${r.id}`,
    title: r.title,
    body: r.body,
    status: r.status,
  })));
  const highSeverity = Array.isArray(guardRes?.pairs) ? guardRes.pairs : [];
  const noise = [];
  let claimCount = 0;
  for (const r of all) {
    try { claimCount += extractLiteralClaims(`${r.title}\n${r.body}`).size; } catch { /* ignore */ }
  }

  return {
    schema: 'kb-hygiene/v1',
    corpora: {
      localKb: { records: localRecords.length, catalogValid: localCatalogValid },
      sharedObsidian: { configured: Boolean(sharedKbRoot), records: sharedRecords.length },
    },
    expired,
    claimsIndexed: claimCount,
    contradictions: {
      block: highSeverity.length,
      noise: noise.length,
      total: highSeverity.length + noise.length,
      items: highSeverity.slice(0, 20),
    },
    ...(asOfMs !== null ? { asOf: new Date(asOfMs).toISOString() } : {}),
    gate: highSeverity.length > 0 ? 'FAIL_CONTRADICTIONS' : (expired.length === 0 ? 'PASS' : 'WARN_EXPIRED'),
  };
}

export function isHygieneGatePass(report) {
  if (!report || typeof report !== 'object') return false;
  const gatePass = String(report.gate || '').startsWith('PASS');
  const noBlockingContradictions = !((report.contradictions?.block || 0) > 0);
  const hasLocalRecords = (report.corpora?.localKb?.records || 0) !== 0;
  const localCatalogValid = Boolean(report.corpora?.localKb?.catalogValid);
  return gatePass && noBlockingContradictions && hasLocalRecords && localCatalogValid;
}

/**
 * Deterministic A-MEM candidate link suggester.
 * Strictly emits links between EXISTING record IDs using lexical token Jaccard overlap —
 * never hallucinates non-existent wikilinks.
 */
export function suggestDeterministicLinks({ repoRoot, sharedKbRoot = '', maxPerRecord = 3, minJaccard = 0.12, asOf = null } = {}) {
  const asOfMs = asOf && Number.isFinite(Date.parse(asOf)) ? Date.parse(asOf) : null;
  const all = [
    ...loadKbCorpus(repoRoot, 'local-kb', { includeDraft: false, asOfMs }),
    ...(sharedKbRoot ? loadKbCorpus(sharedKbRoot, 'shared-obsidian', { includeDraft: false, asOfMs }) : []),
  ];
  const validIds = new Set(all.map((r) => r.id));
  const tokenSets = all.map((r) => ({
    record: r,
    tokens: new Set(tokenizeQuery(`${r.title} ${r.path} ${r.body.slice(0, 1200)}`)),
  }));
  const suggestions = [];
  for (let i = 0; i < tokenSets.length; i++) {
    const a = tokenSets[i];
    if (a.tokens.size === 0) continue;
    const candidates = [];
    for (let j = 0; j < tokenSets.length; j++) {
      if (i === j) continue;
      const b = tokenSets[j];
      if (!validIds.has(b.record.id) || b.tokens.size === 0) continue;
      let inter = 0;
      for (const tok of a.tokens) {
        if (b.tokens.has(tok)) inter += 1;
      }
      if (inter === 0) continue;
      const union = a.tokens.size + b.tokens.size - inter;
      const score = union > 0 ? inter / union : 0;
      if (score >= minJaccard) {
        candidates.push({ targetId: b.record.id, targetSource: b.record.source, score: Number(score.toFixed(4)) });
      }
    }
    candidates.sort((x, y) => y.score - x.score || x.targetId.localeCompare(y.targetId));
    const top = candidates.slice(0, Math.max(1, Math.min(5, Number(maxPerRecord) || 3)));
    if (top.length > 0) {
      suggestions.push({ sourceId: a.record.id, source: a.record.source, links: top });
    }
  }
  return {
    schema: 'kb-link-suggestions/v1',
    recordCount: all.length,
    existingIdCount: validIds.size,
    suggestions,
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

const RECALL_EVAL_PAIRS = Object.freeze([
  { id: 'rec-sqlite', title: 'Блокировки SQLite WAL', body: 'Используй immutable=1 fallback при чтении базы данных.', query: 'блокировка sqlite' },
  { id: 'rec-bundle', title: 'Пересборка бандла интерфейса', body: 'После git rebase пересобирай control-center dist/app.html.', query: 'пересборки бандла rebase' },
  { id: 'rec-worktree', title: 'Удаление пустых оболочек worktree', body: 'После worktree remove запускай git worktree prune.', query: 'оболочки worktree prune' },
  { id: 'rec-gitleaks', title: 'Утечки секретов в тестах', body: 'Не пиши сырые токены в тестах — Gitleaks заблокирует loose blob.', query: 'утечка секретов gitleaks' },
  { id: 'rec-powershell', title: 'Алиас ac в PowerShell', body: 'Всегда вызывай ac.cmd вместо голого ac (Add-Content).', query: 'алиас powershell ac.cmd' },
  { id: 'rec-node-perm', title: 'Node 24 permission flags', body: 'Pass separate --allow-fs-read flags on Windows instead of comma-separated.', query: 'allow-fs-read permission windows' },
  { id: 'rec-ssrf', title: 'SSRF protection in safeFetch', body: 'Block private loopback and link-local IP ranges fail-closed.', query: 'ssrf loopback safeFetch' },
  { id: 'rec-malfex', title: 'Anti-MALFEX tool guard', body: 'Normalize tool names with NFKC and block BIDI homoglyphs.', query: 'malfex homoglyph nfkc' },
  { id: 'rec-oracle', title: 'Test oracle ratchet baseline', body: 'Scan all 4 test roots for empty catch and fake PASS outputs.', query: 'oracle ratchet empty catch' },
  { id: 'rec-obsidian', title: 'Obsidian ReadOnly canon policy', body: 'Never mutate knowledge/records directly; emit notes/40-proposals.', query: 'obsidian proposals readonly' },
]);

export function evalRecallPrecisionAt3() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-recall-eval-'));
  try {
    fs.mkdirSync(path.join(tmp, 'knowledge', 'records'), { recursive: true });
    for (const p of RECALL_EVAL_PAIRS) {
      fs.writeFileSync(path.join(tmp, 'knowledge', 'records', `${p.id}.md`), p.body, 'utf8');
    }
    fs.writeFileSync(path.join(tmp, 'knowledge', 'catalog.json'), JSON.stringify({
      records: RECALL_EVAL_PAIRS.map((p) => ({
        id: p.id,
        status: 'accepted',
        title: p.title,
        path: `knowledge/records/${p.id}.md`,
      })),
    }), 'utf8');
    let hits = 0;
    const misses = [];
    for (const p of RECALL_EVAL_PAIRS) {
      const res = runFederatedSearch({
        query: p.query,
        repoRoot: tmp,
        acDbPath: path.join(tmp, '__none__.sqlite'),
        limit: 3,
      });
      if (res.results.some((r) => r.id === p.id)) hits += 1;
      else misses.push({ expected: p.id, query: p.query, got: res.results.map((r) => r.id) });
    }
    return {
      schema: 'kb-recall-eval/v1',
      totalQueries: RECALL_EVAL_PAIRS.length,
      hitsAt3: hits,
      precisionAt3: Number((hits / RECALL_EVAL_PAIRS.length).toFixed(3)),
      misses,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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
  let recallEval = null;
  try { recallEval = evalRecallPrecisionAt3(); } catch { recallEval = null; }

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
      recallPrecisionAt3: {
        value: null,
        defined: false,
        reason: 'requires_labeled_eval_set',
      },
      syntheticRecallAt3: recallEval
        ? {
            value: recallEval.precisionAt3,
            defined: true,
            mode: 'synthetic_bilingual_benchmark',
            hitsAt3: recallEval.hitsAt3,
            totalQueries: recallEval.totalQueries,
          }
        : { value: null, defined: false, reason: 'tmp_unavailable' },
      kbHygiene: hygiene,
    },
  };
}

function emitHygieneReport({ repoRoot, sharedKbRoot, asOf }) {
  const report = runHygieneCheck({ repoRoot, sharedKbRoot, asOf });
  console.log(JSON.stringify(report, null, 2));
  if (!isHygieneGatePass(report)) process.exit(1);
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

  if (flags['lineage-record']) {
    const dbPath = path.resolve(String(flags['lineage-db'] || path.join(repoRoot, '.cache', 'kb-lineage.sqlite')));
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const lin = openKbLineage(dbPath);
    try {
      const res = lin.record({
        recordId: String(flags['lineage-record']),
        source: String(flags.source || 'local-kb'),
        contentSha256: String(flags.sha256 || '0'.repeat(64)),
        parentId: String(flags.parent || ''),
        summary: String(flags.summary || ''),
      });
      console.log(JSON.stringify(res, null, 2));
    } finally {
      lin.close();
    }
    return;
  }

  if (flags.withdraw) {
    const dbPath = path.resolve(String(flags['lineage-db'] || path.join(repoRoot, '.cache', 'kb-lineage.sqlite')));
    const lin = openKbLineage(dbPath);
    try {
      console.log(JSON.stringify(lin.withdraw(String(flags.withdraw)), null, 2));
    } finally {
      lin.close();
    }
    return;
  }

  if (flags['verify-forget']) {
    const dbPath = path.resolve(String(flags['lineage-db'] || path.join(repoRoot, '.cache', 'kb-lineage.sqlite')));
    const lin = openKbLineage(dbPath);
    try {
      const res = lin.verifyForget(String(flags['verify-forget']));
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exit(1);
    } finally {
      lin.close();
    }
    return;
  }

  if (flags['eval-recall']) {
    const ev = evalRecallPrecisionAt3();
    console.log(JSON.stringify(ev, null, 2));
    if (ev.precisionAt3 < 0.8) process.exit(1);
    return;
  }

  if (flags['self-test']) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-hygiene-test-'));
    try {
      fs.mkdirSync(path.join(tmp, 'knowledge', 'records'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'knowledge', 'records', 'r1.md'), 'retry policy timeout backoff circuit breaker', 'utf8');
      fs.writeFileSync(path.join(tmp, 'knowledge', 'records', 'r2.md'), 'retry policy timeout backoff exponential', 'utf8');
      fs.writeFileSync(path.join(tmp, 'knowledge', 'records', 'r3.md'), 'future architecture memo', 'utf8');
      fs.writeFileSync(path.join(tmp, 'knowledge', 'catalog.json'), JSON.stringify({
        records: [
          { id: 'rec-1', status: 'accepted', title: 'Retry Policy A', path: 'knowledge/records/r1.md', validFrom: '2026-01-01T00:00:00Z' },
          { id: 'rec-2', status: 'accepted', title: 'Retry Policy B', path: 'knowledge/records/r2.md', validFrom: '2026-01-01T00:00:00Z', expiresAt: '2026-06-01T00:00:00Z' },
          { id: 'rec-3', status: 'accepted', title: 'Future Record', path: 'knowledge/records/r3.md', validFrom: '2027-01-01T00:00:00Z' },
        ],
      }), 'utf8');
      const hEarly = runHygieneCheck({ repoRoot: tmp, asOf: '2026-03-01T00:00:00Z' });
      if (hEarly.corpora.localKb.records !== 2 || hEarly.expired.length !== 0) {
        throw new Error(`SELFTEST_FAIL:asof_early records=${hEarly.corpora.localKb.records} expired=${hEarly.expired.length}`);
      }
      const hLate = runHygieneCheck({ repoRoot: tmp, asOf: '2026-12-01T00:00:00Z' });
      if (hLate.corpora.localKb.records !== 2 || hLate.expired.length !== 1) {
        throw new Error(`SELFTEST_FAIL:asof_late records=${hLate.corpora.localKb.records} expired=${hLate.expired.length}`);
      }
      // Hygiene CLI gate fail-closed cases: valid passes, expired/missing/corrupt/blocking contradiction fail.
      if (!isHygieneGatePass(hEarly)) throw new Error('SELFTEST_FAIL:hygiene_gate_rejected_valid_corpus');
      if (isHygieneGatePass(hLate)) throw new Error('SELFTEST_FAIL:hygiene_gate_accepted_expired_corpus');
      const missingCatalogRoot = path.join(tmp, 'missing-catalog');
      fs.mkdirSync(missingCatalogRoot, { recursive: true });
      const hMissing = runHygieneCheck({ repoRoot: missingCatalogRoot });
      if (isHygieneGatePass(hMissing)) throw new Error('SELFTEST_FAIL:hygiene_gate_accepted_missing_catalog');
      const corruptCatalogRoot = path.join(tmp, 'corrupt-catalog');
      fs.mkdirSync(path.join(corruptCatalogRoot, 'knowledge'), { recursive: true });
      fs.writeFileSync(path.join(corruptCatalogRoot, 'knowledge', 'catalog.json'), '{ corrupt json', 'utf8');
      const hCorrupt = runHygieneCheck({ repoRoot: corruptCatalogRoot });
      if (isHygieneGatePass(hCorrupt)) throw new Error('SELFTEST_FAIL:hygiene_gate_accepted_corrupt_catalog');
      // Real catalog contradiction must be detected end-to-end by runHygieneCheck (no fake mock field).
      const conflictRoot = path.join(tmp, 'conflict-catalog');
      fs.mkdirSync(path.join(conflictRoot, 'knowledge', 'records'), { recursive: true });
      fs.writeFileSync(path.join(conflictRoot, 'knowledge', 'records', 'c1.md'), 'Always enable retry timeout backoff at 5000 ms for HTTP client.', 'utf8');
      fs.writeFileSync(path.join(conflictRoot, 'knowledge', 'records', 'c2.md'), 'Never enable retry timeout backoff at 500 ms for HTTP client.', 'utf8');
      fs.writeFileSync(path.join(conflictRoot, 'knowledge', 'catalog.json'), JSON.stringify({
        records: [
          { id: 'c-1', status: 'accepted', title: 'HTTP Retry Timeout Policy', path: 'knowledge/records/c1.md', validFrom: '2026-01-01T00:00:00Z' },
          { id: 'c-2', status: 'accepted', title: 'HTTP Retry Timeout Policy', path: 'knowledge/records/c2.md', validFrom: '2026-01-01T00:00:00Z' },
        ],
      }), 'utf8');
      const hConflict = runHygieneCheck({ repoRoot: conflictRoot, asOf: '2026-03-01T00:00:00Z' });
      if ((hConflict.contradictions?.block || 0) < 1 || isHygieneGatePass(hConflict)) {
        throw new Error(`SELFTEST_FAIL:hygiene_gate_accepted_blocking_contradiction:${JSON.stringify(hConflict.contradictions)}`);
      }
      const links = suggestDeterministicLinks({ repoRoot: tmp, asOf: '2026-12-01T00:00:00Z' });
      if (links.suggestions.length < 2) throw new Error('SELFTEST_FAIL:links_missing');
      const validIds = new Set(['rec-1', 'rec-2']);
      for (const s of links.suggestions) {
        for (const l of s.links) {
          if (!validIds.has(l.targetId)) throw new Error(`SELFTEST_FAIL:hallucinated_id=${l.targetId}`);
        }
      }
      // kb-lineage round-trip: record -> withdraw -> verifyForget
      const linDb = path.join(tmp, 'lineage.sqlite');
      const lin = openKbLineage(linDb);
      try {
        lin.record({ recordId: 'lin-1', source: 'local-kb', contentSha256: 'a'.repeat(64), summary: 'temp fact' });
        const wd = lin.withdraw('lin-1');
        if (!wd.ok || !wd.secureDeleted || !wd.gitHistoryImmutableNotice) throw new Error('SELFTEST_FAIL:lineage_withdraw');
        const vf = lin.verifyForget('lin-1');
        if (!vf.ok) throw new Error('SELFTEST_FAIL:lineage_verify_forget');
      } finally {
        lin.close();
      }
      // Recall Precision@3 bilingual eval benchmark
      const ev = evalRecallPrecisionAt3();
      if (ev.precisionAt3 < 0.8) throw new Error(`SELFTEST_FAIL:recall_eval=${ev.precisionAt3}`);
      console.log(`KB-HYGIENE-M4-SELFTEST=PASS cases=6 recallAt3=${ev.precisionAt3}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    return;
  }

  if (flags['suggest-links']) {
    const res = suggestDeterministicLinks({
      repoRoot,
      sharedKbRoot,
      asOf: typeof flags['as-of'] === 'string' ? flags['as-of'] : null,
      maxPerRecord: Number(flags.limit || 3),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (flags.scorecard) {
    console.log(JSON.stringify(buildScorecard({ repoRoot, sharedKbRoot, acDbPath }), null, 2));
    return;
  }

  if (flags.hygiene) {
    emitHygieneReport({
      repoRoot,
      sharedKbRoot,
      asOf: typeof flags['as-of'] === 'string' ? flags['as-of'] : null,
    });
    return;
  }

  emitHygieneReport({
    repoRoot,
    sharedKbRoot,
    asOf: typeof flags['as-of'] === 'string' ? flags['as-of'] : null,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
